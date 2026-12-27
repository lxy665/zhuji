"""Plan links and calendar-file imports. Link tokens are accepted only in request bodies."""
from datetime import date as CalendarDate, timedelta, UTC
from hashlib import sha256
import json
from secrets import token_urlsafe
from typing import Annotated, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import Field, StringConstraints, ValidationError, model_validator
from sqlalchemy import select

from app.api.accounts import Current, Db
from app.api.auth_schemas import Input
from app.api.goals import GoalInput
from app.api.planning import Guided, save_goal_rows, save_section
from app.api.sync_schemas import Event, Item, Mutation, WorkoutPayload
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import Goal, PlanCopy, PlanEvent, PlanShare, WorkspaceSection, Workout
from app.services.accounts import lock_principal
from app.services.insights import local_date
from app.services.operations import operation
from app.services.planner import Group, TaskDraft, exercise_group, recovery, week
from app.services.sync import item_snapshot, mutate

router = APIRouter(prefix="/plan-shares", tags=["Plan sharing"])
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Token = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]
Clock = Annotated[str, StringConstraints(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")]


class ShareItem(Input):
    action: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    mode: Literal["reps", "time"]
    sets: Annotated[int, Field(ge=1, le=2_000_000_000)]
    reps: Annotated[int, Field(ge=1, le=2_000_000_000)] | None = None
    targetSec: Annotated[int, Field(ge=1, le=2_000_000_000)]
    restSec: Annotated[int, Field(ge=0, le=2_000_000_000)]
    weightKg: Annotated[float, Field(ge=0, le=999_999_999, allow_inf_nan=False)] | None = None


class ShareSession(Input):
    offset: Annotated[int, Field(ge=0, le=3660)]
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    startTime: Clock
    durationMin: Annotated[int, Field(ge=1, le=1440)]
    items: Annotated[list[ShareItem], Field(min_length=1, max_length=200)]
    group: Group | None = None
    phase: Title = "训练计划"
    requires: Annotated[list[int], Field(max_length=32)] = Field(default_factory=list)


class SharePlan(Input):
    version: Literal[1]
    kind: Literal["goal", "calendar"]
    id: UUID
    title: Title
    origin: CalendarDate | None = None
    sessions: Annotated[list[ShareSession], Field(min_length=1, max_length=1000)]

    @model_validator(mode="after")
    def validate_plan(self):
        if self.kind == "calendar":
            if self.origin is None or any(s.requires for s in self.sessions):
                raise ValueError("日历分享缺少起始日期或包含目标依赖")
        else:
            if self.origin is not None or len(self.sessions) > 84 or max(s.offset for s in self.sessions) > 730:
                raise ValueError("目标分享的范围无效")
            for index, session in enumerate(self.sessions):
                if any(dep < 0 or dep >= index or self.sessions[dep].offset >= session.offset
                       for dep in session.requires):
                    raise ValueError("有训练缺少更早的前置场次")
        return self


class CreateShare(Input):
    goal_id: UUID
    title: Title
    event_ids: Annotated[list[UUID], Field(min_length=1, max_length=84)]
    permission: Literal["preview", "copy"]
    days: Literal[1, 7, 30] = 7


class Link(Input):
    token: Token


class SlotOverride(Input):
    date: CalendarDate | None = None
    time: Clock | None = None


class Dates(Input):
    start: CalendarDate
    first_time: Clock | None = None
    overrides: Annotated[dict[int, SlotOverride], Field(max_length=1000)] = Field(default_factory=dict)


class LinkCopy(Link, Dates):
    operation_id: UUID | None = None


class CalendarCopy(Dates):
    plan: SharePlan
    operation_id: UUID | None = None


def output(data, response):
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=data)


def meta(share):
    now = utc_now()
    return {"id": str(share.id), "title": share.snapshot["title"], "permission": share.permission,
            "created_at": share.created_at.replace(tzinfo=UTC), "expires_at": share.expires_at.replace(tzinfo=UTC),
            "status": "revoked" if share.revoked_at else "expired" if share.expires_at <= now else "active"}


def owned_goal(db, owner, goal_id):
    row = db.get(Goal, goal_id)
    if not row or row.owner_user_id != owner or row.archived_at is not None:
        raise HTTPException(404, "训练目标不存在")
    return row


def owned_section(db, owner):
    return db.get(WorkspaceSection, (owner, "planning"), with_for_update=True)


@router.post("/create")
def create(payload: CreateShare, principal: Current, db: Db, response: Response, request: Request):
    owner = lock_principal(db, principal)
    owned_goal(db, owner.id, payload.goal_id)
    section = owned_section(db, owner.id)
    entry = next((Guided.model_validate(g) for g in (section.payload if section else [])
                  if g["id"] == str(payload.goal_id) and g["status"] != "draft"), None)
    chosen = set(payload.event_ids)
    if not entry or not chosen <= set(entry.eventIds):
        raise HTTPException(422, "请选择该目标中已经加入日历的训练")
    tasks = {t.id: t for t in entry.tasks}
    for key in chosen:
        for dependency in tasks[key].prerequisites:
            if dependency not in chosen:
                required = tasks.get(dependency)
                raise HTTPException(422, f"「{tasks[key].workout.name}」需要一并选择「{required.workout.name if required else '前置训练'}」")
    events = db.scalars(select(PlanEvent).where(
        PlanEvent.owner_user_id == owner.id, PlanEvent.goal_task_id.in_(chosen), PlanEvent.deleted_at.is_(None),
    ).order_by(PlanEvent.scheduled_date, PlanEvent.sync_key)).all()
    if len(events) != len(chosen) or {e.goal_task_id for e in events} != chosen:
        raise HTTPException(409, "关联训练已变化，请同步后重新选择")
    slots = sorted(events, key=lambda e: (e.scheduled_date, e.workout.start_time.strftime("%H:%M") if e.workout else tasks[e.goal_task_id].workout.startTime, e.sync_key))
    indices = {event.goal_task_id: i for i, event in enumerate(slots)}
    start = slots[0].scheduled_date
    sessions = []
    for event in slots:
        task = tasks[event.goal_task_id]
        workout = event.workout
        if not workout:
            raise HTTPException(409, "关联训练已变化，请同步后重新选择")
        try:
            items = [ShareItem.model_validate(item_snapshot(item).model_dump(exclude={"id", "note"}))
                     for item in workout.items if not item.deleted_at]
            sessions.append(ShareSession(offset=(event.scheduled_date-start).days, name=workout.name,
                            startTime=workout.start_time.strftime("%H:%M"), durationMin=workout.duration_min, group=task.group,
                            phase="训练计划", requires=[indices[d] for d in task.prerequisites], items=items))
        except ValidationError as failure:
            raise HTTPException(422, f"「{workout.name}」的日期、时长或动作不符合分享范围") from failure
    now = utc_now()
    token = token_urlsafe(32)
    share_id = uuid4()
    try:
        plan = SharePlan(version=1, kind="goal", id=share_id, title=payload.title, sessions=sessions)
    except ValidationError as failure:
        raise HTTPException(422, "选中场次跨越的日期过长，或前置场次没有排在关联训练之前") from failure
    row = PlanShare(id=share_id, owner_user_id=owner.id, goal_id=payload.goal_id, token_hash=sha256(token.encode()).digest(),
                    permission=payload.permission, snapshot=plan.model_dump(mode="json", exclude_none=True),
                    created_at=now, expires_at=now+timedelta(days=payload.days))
    db.add(row)
    db.commit()
    operation(request, resource_id=row.id)
    return output({**meta(row), "token": token}, response)


@router.get("/manage/{goal_id}")
def manage(goal_id: UUID, principal: Current, db: Db, response: Response):
    owned_goal(db, principal.user.id, goal_id)
    rows = db.scalars(select(PlanShare).where(PlanShare.owner_user_id == principal.user.id, PlanShare.goal_id == goal_id)
                      .order_by(PlanShare.created_at.desc()).limit(100))
    return output({"items": [meta(row) for row in rows]}, response)


@router.post("/revoke/{share_id}")
def revoke(share_id: UUID, principal: Current, db: Db, response: Response):
    owner = lock_principal(db, principal)
    row = db.scalar(select(PlanShare).where(PlanShare.id == share_id, PlanShare.owner_user_id == owner.id).with_for_update())
    if not row:
        raise HTTPException(404, "分享链接不存在")
    if not row.revoked_at:
        row.revoked_at = utc_now()
        db.commit()
    return output(meta(row), response)


def find_share(db, token, *, lock=False):
    query = select(PlanShare).where(PlanShare.token_hash == sha256(token.encode()).digest())
    row = db.scalar(query.with_for_update() if lock else query)
    if not row:
        raise HTTPException(404, "分享链接无效")
    return row


def active_share(db, row):
    if row.revoked_at:
        raise HTTPException(410, "分享链接已撤销")
    if row.expires_at <= utc_now():
        raise HTTPException(410, "分享链接已过期")
    owned_goal(db, row.owner_user_id, row.goal_id)


@router.post("/preview")
def preview(payload: Link, db: Db, response: Response, request: Request):
    row = find_share(db, payload.token)
    active_share(db, row)
    operation(request, resource_id=row.id)
    return output({"plan": row.snapshot, "permission": row.permission, "expires_at": row.expires_at.replace(tzinfo=UTC)}, response)


def minutes(value):
    hour, minute = map(int, value.split(":"))
    return hour * 60 + minute


def clock(value):
    return f"{value // 60:02d}:{value % 60:02d}"


def planned_slots(plan, placement):
    shift = minutes(placement.first_time) - minutes(plan.sessions[0].startTime) if placement.first_time else 0
    slots = []
    if any(index < 0 or index >= len(plan.sessions) for index in placement.overrides):
        raise HTTPException(422, "调整的场次不存在")
    for index, session in enumerate(plan.sessions):
        override = placement.overrides.get(index)
        day = override.date if override and override.date else placement.start+timedelta(days=session.offset)
        if day < placement.start or day > placement.start+timedelta(days=730 if plan.kind == "goal" else 3660):
            raise HTTPException(422, f"「{session.name}」超出导入日期范围，请重新选择日期")
        start = minutes(override.time) if override and override.time else minutes(session.startTime) + shift
        if start < 0 or start + session.durationMin > 1440:
            raise HTTPException(422, f"「{session.name}」超出当天，请调整所选时间")
        if plan.kind == "goal" and start + session.durationMin == 1440:
            raise HTTPException(422, f"「{session.name}」结束时间超出目标可用时段，请提前开始")
        slots.append((day, start, session))
    for day, _, session in slots:
        for dependency in session.requires:
            if slots[dependency][0] >= day:
                raise HTTPException(409, f"「{session.name}」需要排在「{slots[dependency][2].name}」之后")
    return slots


def validate_calendar(db, owner, slots, goals, *, is_goal):
    first = min(day for day, _, _ in slots)
    last = max(day for day, _, _ in slots)
    groups = {f"event:{task.id}": task.group for goal in goals for task in goal.tasks}
    paused = {f"event:{i}" for goal in goals if goal.status == "paused" for i in goal.eventIds}
    rows = db.execute(select(PlanEvent, Workout).join(Workout, Workout.plan_event_id == PlanEvent.id).where(
        PlanEvent.owner_user_id == owner, PlanEvent.deleted_at.is_(None), PlanEvent.status != "skipped",
        PlanEvent.scheduled_date.between(first-timedelta(days=1), last+timedelta(days=1)),
    ))
    busy = [(event.scheduled_date, workout.start_time.hour*60+workout.start_time.minute, workout.duration_min,
             workout.name, groups.get(event.sync_key) or exercise_group([i.action for i in workout.items if not i.deleted_at]))
            for event, workout in rows if event.sync_key not in paused or event.status in ("done", "partial")]
    week_counts = {}
    goal_days = set()
    for day, start, session in slots:
        inferred = exercise_group([item.action for item in session.items])
        group = (session.group or inferred) if is_goal else inferred
        for occupied, other_time, duration, name, other_group in busy:
            if day == occupied and start < other_time+duration and other_time < start+session.durationMin:
                raise HTTPException(409, f"「{session.name}」（{day} {clock(start)}）与「{name}」时间重叠，请调整导入日期或时间")
            if recovery(group) and group == other_group and abs((day-occupied).days) <= 1:
                raise HTTPException(409, f"「{session.name}」与「{name}」的恢复间隔不足，请调整导入日期")
        if is_goal and day in goal_days:
            raise HTTPException(409, f"「{session.name}」与另一目标场次同日，请选择其他日期")
        busy.append((day, start, session.durationMin, session.name, group))
        goal_days.add(day)
        week_counts[week(day)] = week_counts.get(week(day), 0)+1
    if is_goal and (max(week_counts.values()) > 7 or any(s.durationMin > 240 for _, _, s in slots)):
        raise HTTPException(422, "选中的训练超过目标支持的单周场次或单场时长，请减少分享场次")


def previous_copy(db, owner, kind, source, operation_id):
    return db.scalar(select(PlanCopy).where(PlanCopy.owner_user_id == owner, PlanCopy.source_kind == kind,
                                            PlanCopy.source_key == source, PlanCopy.operation_id == operation_id))


def write_copy(db, principal, owner, plan, placement, source):
    document = plan.model_dump(mode="json", exclude_none=True)
    if placement.operation_id is not None:
        document = {"plan": document, "placement": placement.model_dump(
            mode="json", include={"start", "first_time", "overrides"}, exclude_none=True)}
    digest = sha256(json.dumps(document, sort_keys=True).encode()).digest()
    earlier = previous_copy(db, owner.id, plan.kind, source, placement.operation_id)
    if earlier:
        if earlier.fingerprint != digest:
            raise HTTPException(409, "此分享编号已有不同的内容")
        return {**earlier.result, "already_copied": True}
    today = local_date(utc_now())
    earliest = today if plan.kind == "goal" else CalendarDate(1900, 1, 1)
    if not earliest <= placement.start <= today+timedelta(days=730):
        raise HTTPException(422, "请选择有效的开始日期")
    slots = planned_slots(plan, placement)
    section = owned_section(db, owner.id)
    goals = [Guided.model_validate(g) for g in (section.payload if section else [])]
    validate_calendar(db, owner.id, slots, goals, is_goal=plan.kind == "goal")
    copy_id = uuid4()
    task_ids = [uuid5(copy_id, f"session-{i}") for i in range(len(slots))]
    workouts = [WorkoutPayload(id=str(event_id), name=session.name, startTime=clock(start), durationMin=session.durationMin,
        items=[Item(id=str(uuid5(event_id, f"item-{i}")), **item.model_dump()) for i, item in enumerate(session.items)])
        for event_id, (_, start, session) in zip(task_ids, slots)]
    goal_id = None
    if plan.kind == "goal":
        if len(goals) >= 100:
            raise HTTPException(409, "训练目标已达到数量上限")
        week_counts = {}
        for day, _, _ in slots:
            week_counts[week(day)] = week_counts.get(week(day), 0)+1
        weekdays = sorted({day.isoweekday() for day, _, _ in slots})
        max_minutes = max(session.durationMin for _, _, session in slots)
        start = min(minute for _, minute, _ in slots)
        end = max(minute+s.durationMin for _, minute, s in slots)
        frequency = max(week_counts.values())
        goal_id = uuid5(copy_id, "goal")
        goal = GoalInput(title=plan.title, start_date=placement.start, end_date=max(day for day, _, _ in slots),
                         availability={"weekdays":weekdays, "start_time":clock(start), "end_time":clock(end),
                                       "sessions_per_week":min(frequency, len(weekdays)),
                                       "minutes_per_session":max_minutes, "minutes_per_week":frequency*max_minutes,
                                       "level":"beginner"})
        tasks = [TaskDraft(id=event_id, workout=work, phase=session.phase, group=session.group or "mobility",
                           prerequisites=[task_ids[d] for d in session.requires])
                 for event_id, work, (_, _, session) in zip(task_ids, workouts, slots)]
        entry = Guided(id=goal_id, status="active", goal=goal, tasks=tasks, eventIds=task_ids)
        save_goal_rows(db, owner.id, entry)
        save_section(db, owner.id, "planning", [g.model_dump(mode="json") for g in [*goals, entry]])
    for event_id, work, (day, _, _) in zip(task_ids, workouts, slots):
        event = Event(date=day, workout=work, status="pending", createdAt=utc_now().replace(tzinfo=UTC))
        stored = mutate(db, principal, Mutation(mutationId=f"share:{event_id}", key=f"event:{event_id}",
                                                expectedVersion=0, event=event), commit=False)
        if stored.outcome != "applied" or not stored.record:
            raise HTTPException(409, "日历已变化，复制未完成，请重新预览")
        if goal_id:
            db.get(PlanEvent, stored.record.cloudId).goal_task_id = event_id
    result = {"goal_id": str(goal_id) if goal_id else None, "count": len(slots), "first_day": str(min(day for day, _, _ in slots))}
    db.add(PlanCopy(id=copy_id, owner_user_id=owner.id, source_kind=plan.kind, source_key=source,
                    goal_id=goal_id, operation_id=placement.operation_id, fingerprint=digest, result=result))
    db.flush()
    if goal_id:
        db.get(Goal, goal_id).source_copy_id = copy_id
    db.commit()
    return {**result, "already_copied": False}


@router.post("/copy")
def copy_link(payload: LinkCopy, principal: Current, db: Db, response: Response, request: Request):
    owner = lock_principal(db, principal)
    row = find_share(db, payload.token, lock=True)
    active_share(db, row)
    if row.permission != "copy":
        raise HTTPException(403, "此链接仅供预览，无法复制训练计划")
    copied = write_copy(db, principal, owner, SharePlan.model_validate(row.snapshot), payload, row.id)
    operation(request, resource_id=row.id, skip=copied["already_copied"])
    return output(copied, response)


@router.post("/calendar-copy")
def copy_calendar(payload: CalendarCopy, principal: Current, db: Db, response: Response, request: Request):
    if payload.plan.kind != "calendar":
        raise HTTPException(422, "请选择日历计划分享文件")
    owner = lock_principal(db, principal)
    copied = write_copy(db, principal, owner, payload.plan, payload, payload.plan.id)
    operation(request, skip=copied["already_copied"])
    return output(copied, response)
