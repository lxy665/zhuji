"""Guided planning preview and atomic calendar/workspace operations."""
from hashlib import sha256
import json
import logging
from datetime import UTC, timedelta
from time import monotonic
from typing import Annotated, Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field
from sqlalchemy import select

from app.api.accounts import Current, Db
from app.api.auth_schemas import Input
from app.api.goals import CONSTRAINT_KIND, GoalInput, get_goal
from app.api.product import AiRequest, Section, ai, verify_payload
from app.api.sync_schemas import Event, Mutation
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import Goal, GoalConstraint, Phase, PlanEvent, SyncReceipt, Task, Workout, WorkspaceSection
from app.services.accounts import lock_principal, throttle
from app.services.operations import operation, solver_result
from app.services.plan_comparison import ChoiceId, CompareDays, check_comparison, compare, sign_comparison
from app.services.planner import MAX_TASKS, Busy, Schedule, Slot, TaskDraft, exercise_group, solve, validate
from app.services.planner_draft import confirmed_goal, draft_tasks
from app.services.sync import mutate

router = APIRouter(tags=["Guided planning"])
logger = logging.getLogger(__name__)


class Message(Input):
    role: Literal["user", "assistant"]
    content: Annotated[str, Field(min_length=1, max_length=6000)]


class Interview(Input):
    messages: Annotated[list[Message], Field(min_length=1, max_length=16)]
    app_version: Annotated[str, Field(max_length=24)]


TOOLS = [
    {"type": "function", "function": {"name": "read_planning_context", "description": "查询当前用户的目标与日历",
                                     "parameters": {"type": "object", "properties": {}, "additionalProperties": False}}},
    {"type": "function", "function": {"name": "create_plan_draft", "description": "提交草案，不写日历",
                                     "parameters": {"type": "object", "required": ["draft"], "properties": {
                                         "draft": {"type": "object"}}, "additionalProperties": False}}},
]


def agent_output(content):
    try:
        value = json.loads(content) if isinstance(content, str) else content
        if not isinstance(value, dict) or set(value) - {"questions", "profile", "command", "task_changes", "tasks"}:
            raise ValueError
        if "questions" in value and (not isinstance(value["questions"], list) or len(value["questions"]) > 2
                                     or any(not isinstance(q, str) or len(q) > 250 for q in value["questions"])):
            raise ValueError
        if "profile" in value and not isinstance(value["profile"], dict):
            raise ValueError
        if "command" in value and value["command"] not in ("edit", "pause", "resume", "end"):
            raise ValueError
        for name in ("task_changes", "tasks"):
            if name in value and (not isinstance(value[name], list) or len(value[name]) > 32
                                  or any(not isinstance(row, dict) for row in value[name])):
                raise ValueError
        return json.dumps(value, ensure_ascii=False)
    except (ValueError, TypeError):
        raise HTTPException(502, "助手草案格式有误，请重试") from None



def generate_draft(payload, request, db, principal, count, goal):
    from app.services.planner_prompt import DRAFT_PROMPT, DRAFT_VERSION

    began = monotonic()
    for attempt in range(2):
        # Keep the second response short enough for the current mobile request timeout.
        templates = min(count, 3) if count > 8 or attempt else None
        requirement = (
            f"生成 1 到 {templates} 个可重复使用的必排训练模板，全部 required=true。服务端会按顺序展开到 {count} 次。"
            if templates is not None else f"生成恰好 {count} 次必排训练，可另加少量可选训练。"
        )
        messages = [{"role": "system", "content": f"{DRAFT_PROMPT}\n{requirement}"},
                    *[message.model_dump() for message in payload.messages]]
        response = ai(AiRequest(app_version=payload.app_version, max_tokens=4096,
                                response_format={"type": "json_object"}, messages=messages),
                      principal, db, request)
        try:
            choice = response.data["choices"][0]
            message = choice["message"]
            content = message.get("content")
            if choice.get("finish_reason") == "length" or message.get("tool_calls") or not isinstance(content, str):
                raise ValueError
            tasks = draft_tasks(content, count, goal, templates)
        except (AttributeError, ValueError, TypeError, IndexError, KeyError) as error:
            logger.info("planning_draft_invalid prompt_version=%s attempt=%d reason=%s",
                        DRAFT_VERSION, attempt + 1, type(error).__name__)
            if monotonic() - began < 22:
                continue
            break
        logger.info("planning_draft_ready prompt_version=%s attempt=%d tasks=%d", DRAFT_VERSION, attempt + 1, len(tasks))
        return SuccessResponse(data={"text": json.dumps({"tasks": tasks}, ensure_ascii=False)})
    raise HTTPException(502, "暂时无法生成训练预览，已保留确认的条件，请稍后重试")


@router.post("/planning/interview")
def interview(payload: Interview, request: Request, db: Db, principal: Current) -> SuccessResponse[dict]:
    confirmed = confirmed_goal(payload.messages[-1].content) if payload.messages[-1].role == "user" else None
    if confirmed:
        return generate_draft(payload, request, db, principal, *confirmed)

    from app.services.planner_prompt import LEGACY_PROMPT, LEGACY_VERSION, PROMPT, VERSION
    cadence = payload.messages[-1].role == "assistant" and payload.messages[-1].content.startswith(
        "问答规则：按每周频率和可训练日推算总场次；")
    prompt, version = (PROMPT, VERSION) if cadence else (LEGACY_PROMPT, LEGACY_VERSION)
    messages = [{"role": "system", "content": prompt}, *[m.model_dump() for m in payload.messages]]
    try:
        for step in range(2):
            response = ai(AiRequest(app_version=payload.app_version, max_tokens=4000, tools=TOOLS,
                                    tool_choice="auto", response_format={"type": "json_object"},
                                    messages=messages), principal, db, request)
            raw = response.data["choices"][0]["message"]
            calls = raw.get("tool_calls") or []
            if not calls:
                return SuccessResponse(data={"text": agent_output(raw.get("content"))})
            if len(calls) != 1:
                break
            call = calls[0]
            function = call["function"]
            arguments = json.loads(function["arguments"])
            if function["name"] == "create_plan_draft":
                return SuccessResponse(data={"text": agent_output(arguments.get("draft"))})
            if function["name"] != "read_planning_context" or step or arguments != {}:
                break
            goals = db.scalars(select(Goal).where(Goal.owner_user_id == principal.user.id, Goal.archived_at.is_(None))
                               .order_by(Goal.created_at.desc()).limit(8))
            summary = [{"title": row.title, "status": row.status, "start": str(row.start_date), "end": str(row.end_date),
                        "conditions": [c.settings for c in row.constraints]} for row in goals]
            dates = db.execute(select(PlanEvent.scheduled_date, PlanEvent.status).where(
                PlanEvent.owner_user_id == principal.user.id, PlanEvent.deleted_at.is_(None))
                .order_by(PlanEvent.scheduled_date.desc()).limit(48))
            messages.extend([{"role": "assistant", "content": raw.get("content") or "", "tool_calls": calls},
                             {"role": "tool", "tool_call_id": call["id"], "content": json.dumps(
                                 {"goals": summary, "calendar": [[str(day), status] for day, status in dates]},
                                 ensure_ascii=False)}])
    except (ValueError, TypeError, IndexError, KeyError):
        raise HTTPException(502, "助手草案格式有误，请重试") from None
    finally:
        logger.info("planning_agent prompt_version=%s", version)
    raise HTTPException(502, "助手超出了允许的工具调用次数，请重试")


@router.post("/planning/solve")
def preview(payload: Schedule, db: Db, principal: Current, request: Request) -> SuccessResponse[dict]:
    throttle(db, "planning_preview", str(principal.user.id), 20)
    result = solve(payload)
    operation(request, solver_result(request, result, len(payload.tasks)))
    return SuccessResponse(data=result)


class CompareInput(CompareDays):
    schedule: Schedule
    baseline: Annotated[list[Slot], Field(max_length=MAX_TASKS)]


@router.post("/planning/compare")
def compare_initial(payload: CompareInput, principal: Current, db: Db, request: Request):
    throttle(db, "planning_compare", str(principal.user.id), 12)
    try:
        report = compare(payload.schedule, payload.baseline, payload.preferred_days)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    report["token"] = sign_comparison(principal.user.id, payload.schedule, report["candidates"], request.app.state.settings)
    operation(request, report["status"])
    return SuccessResponse(data=report)


class GoalPhase(Input):
    key: Annotated[str, Field(min_length=1, max_length=120)]
    title: Annotated[str, Field(min_length=1, max_length=120)]


class Guided(Input):
    phases: Annotated[list[GoalPhase], Field(max_length=168)] | None = None
    id: UUID
    goal: GoalInput | None = None
    tasks: Annotated[list[TaskDraft], Field(max_length=MAX_TASKS)] = Field(default_factory=list)
    eventIds: Annotated[list[UUID], Field(max_length=MAX_TASKS)] = Field(default_factory=list)
    messages: Annotated[list[Message], Field(max_length=1000)] = Field(default_factory=list)
    pausedOn: str | None = None
    profile: dict | None = None
    status: Literal["draft", "active", "paused", "ended"]


class InitialChoice(Input):
    id: ChoiceId
    token: Annotated[str, Field(min_length=1, max_length=2048)]


class Apply(Input):
    id: UUID
    cursor: int
    revision: int
    goals: Annotated[list[Guided], Field(max_length=100)]
    events: Annotated[list[Mutation], Field(max_length=2000)]
    sections: dict[Section, list[dict] | dict] | None = None
    revisions: dict[Section, int] = Field(default_factory=dict)
    schedule: Schedule | None = None
    slots: Annotated[list[Slot], Field(max_length=MAX_TASKS)] = Field(default_factory=list)
    comparison_choice: InitialChoice | None = None


def save_goal_rows(db, owner, entry):
    goal = db.get(Goal, entry.id, with_for_update=True)
    if goal and goal.owner_user_id != owner:
        raise HTTPException(409, "目标标识已在使用")
    if not goal:
        goal = Goal(id=entry.id, owner_user_id=owner)
        db.add(goal)
    for key, value in entry.goal.model_dump(exclude={"availability", "status"}).items():
        setattr(goal, key, value)
    goal.status = entry.status
    goal.archived_at = None
    db.flush()
    constraint = next((c for c in goal.constraints if c.kind == CONSTRAINT_KIND), None)
    if not constraint:
        constraint = GoalConstraint(owner_user_id=owner, goal_id=goal.id, kind=CONSTRAINT_KIND)
        db.add(constraint)
    constraint.settings = entry.goal.availability.model_dump(mode="json")
    ranks = {phase.id: phase.position for phase in goal.phases}
    # A phase can exist before the first workout. Keep the original key across renames.
    phases = {p.title: p.key for p in entry.phases or []}
    if len(phases) != len(entry.phases or []):
        raise HTTPException(422, "阶段名称不能重复")
    for task in entry.tasks:
        phases.setdefault(task.phase, task.phase)
    if len(set(phases.values())) != len(phases) or any(not title.strip() for title in phases):
        raise HTTPException(422, "请检查阶段名称和编号")
    rows = {row.id: row for row in goal.phases}
    for title, key in phases.items():
        phase_id = uuid5(entry.id, key)
        if phase_id in rows:
            rows[phase_id].title = title
        else:
            ranks[phase_id] = max(ranks.values(), default=-1) + 1
            db.add(Phase(id=phase_id, goal_id=goal.id, owner_user_id=owner, title=title, position=ranks[phase_id]))
    db.flush()
    for task in entry.tasks:
        phase_id = uuid5(entry.id, phases[task.phase])
        row = db.get(Task, task.id, with_for_update=True)
        if row and (row.owner_user_id != owner or db.get(Phase, row.phase_id).goal_id != goal.id):
            raise HTTPException(409, "任务标识已在使用")
        if not row or row.phase_id != phase_id:
            if not row:
                row = Task(id=task.id, owner_user_id=owner)
                db.add(row)
            # Avoid flushing an incomplete newly-created Task during the position lookup.
            with db.no_autoflush:
                existing = list(db.scalars(select(Task.position).where(Task.phase_id == phase_id)))
            row.phase_id = phase_id
            row.position = max(existing, default=-1) + 1
        row.title, row.duration_min, row.priority = task.workout.name, task.workout.durationMin, task.priority
        row.prerequisites, row.completion_criteria = [str(key) for key in task.prerequisites], task.criteria
        db.flush()


def save_section(db, owner, kind, value):
    verify_payload(kind, value)
    row = db.get(WorkspaceSection, (owner, kind), with_for_update=True)
    if not row:
        db.add(WorkspaceSection(owner_user_id=owner, kind=kind, revision=1, payload=value))
    else:
        row.revision += 1
        row.payload = value


def calendar_blocks(db, owner, spec, goals, originals):
    groups = {f"event:{t.id}": t.group for g in goals for t in g.tasks}
    paused = {f"event:{task}" for g in goals if g.status == "paused" for task in g.eventIds}
    rows = db.execute(select(PlanEvent, Workout).join(Workout, Workout.plan_event_id==PlanEvent.id).where(
        PlanEvent.owner_user_id==owner.id, PlanEvent.deleted_at.is_(None), PlanEvent.status!="skipped",
        PlanEvent.scheduled_date >= spec.goal.start_date-timedelta(days=7),
        PlanEvent.scheduled_date <= spec.goal.end_date+timedelta(days=max(1, 6-spec.goal.end_date.weekday()))))
    fixed = [Busy(date=e.scheduled_date, minute=w.start_time.hour*60+w.start_time.minute,
                  duration=min(w.duration_min, 1440), group=groups.get(e.sync_key) or exercise_group(
                      [item.action for item in w.items if item.deleted_at is None])) for e,w in rows
             if e.sync_key not in originals and (e.status=="done" or e.sync_key not in paused)]
    return fixed


class HistoricalSession(Input):
    goal_id: UUID
    phase_id: UUID
    task: TaskDraft
    slot: Slot


@router.post("/planning/history-session")
def historical_session(payload: HistoricalSession, db: Db, principal: Current) -> SuccessResponse[dict]:
    # Early goals can have several events per task. Keep those links intact.
    owner = lock_principal(db, principal)
    goal = get_goal(db, owner.id, payload.goal_id, lock=True)
    section = db.get(WorkspaceSection, (owner.id, "planning"))
    entries = [Guided.model_validate(g) for g in section.payload] if section else []
    if any(g.id == goal.id for g in entries) or goal.status != "active":
        raise HTTPException(409, "目标已变化，请返回目标列表刷新")
    phase = next((p for p in goal.phases if p.id == payload.phase_id), None)
    task, slot = payload.task, payload.slot
    if not phase or task.phase != phase.title or task.id != slot.id or task.prerequisites or not task.required:
        raise HTTPException(422, "请重新选择目标阶段")
    if db.get(Task, task.id):
        raise HTTPException(409, "任务已保存，请刷新日历")
    constraint = next((c for c in goal.constraints if c.kind == CONSTRAINT_KIND), None)
    if not constraint or not goal.start_date or not goal.end_date or not goal.start_date <= slot.date <= goal.end_date:
        raise HTTPException(422, "请先确认目标日期和训练条件")
    details = GoalInput(title=goal.title, start_date=slot.date, end_date=slot.date, availability=constraint.settings)
    spec = Schedule(goal=details, tasks=[task], minimize_changes=True, preferred=[slot])
    if not validate(spec.model_copy(update={"busy": calendar_blocks(db, owner, spec, entries, set())}), [slot]):
        raise HTTPException(409, "训练时间与当前日历冲突，请重新预览")
    workout = task.workout.model_copy(update={"startTime": f"{slot.minute//60:02d}:{slot.minute%60:02d}"})
    row = Task(id=task.id, phase_id=phase.id, owner_user_id=owner.id, title=workout.name,
               position=max((t.position for t in phase.tasks), default=-1)+1,
               priority=task.priority, duration_min=workout.durationMin, completion_criteria=task.criteria, prerequisites=[])
    db.add(row)
    db.flush()
    result = mutate(db, principal, Mutation(key=f"event:{task.id}", mutationId=f"insert:{task.id}", expectedVersion=0,
                    event=Event(date=slot.date, workout=workout, status="pending", createdAt=utc_now().replace(tzinfo=UTC))), commit=False)
    if result.outcome != "applied" or not result.record:
        raise HTTPException(409, "日程已变化，请刷新日历")
    db.get(PlanEvent, result.record.cloudId).goal_task_id = task.id
    db.commit()
    return SuccessResponse(data={"saved": True})


@router.post("/planning/apply")
def apply(payload: Apply, db: Db, principal: Current, request: Request) -> SuccessResponse[dict]:
    operation(request, skip=True)
    owner = lock_principal(db, principal)
    token = "plan:" + str(payload.id)
    document = payload.model_dump(mode="json")
    if payload.comparison_choice is None:
        document.pop("comparison_choice")
    # Keep pre-upgrade confirmation receipts replayable when optional fields are unused.
    for entry in document["goals"]:
        if entry["phases"] is None:
            entry.pop("phases")
        for task in entry["tasks"]:
            if task["replacementFor"] is None:
                task.pop("replacementFor")
    for mutation in document["events"]:
        if mutation["event"] is not None and mutation["event"]["energyCalibration"] is None:
            mutation["event"].pop("energyCalibration")
        if mutation["event"] is not None and mutation["event"]["startedAt"] is None:
            mutation["event"].pop("startedAt")
    if spec_data := document.get("schedule"):
        for task in spec_data["tasks"]:
            if task["replacementFor"] is None:
                task.pop("replacementFor")
        for key in ("fixed_start", "minimize_changes", "limits"):
            if not spec_data[key]:
                spec_data.pop(key)
    digest = sha256(json.dumps(document, sort_keys=True).encode()).digest()
    receipt = db.get(SyncReceipt, (owner.id, token), with_for_update=True)
    if receipt:
        if receipt.fingerprint != digest:
            raise HTTPException(409, "此确认编号已使用")
        return SuccessResponse(data=receipt.result)
    section = db.get(WorkspaceSection, (owner.id, "planning"), with_for_update=True)
    if owner.sync_cursor != payload.cursor or (section.revision if section else 0) != payload.revision:
        raise HTTPException(409, "日历或目标已变化，请同步后重新预览")
    choice_receipt = None
    if payload.comparison_choice:
        choice = payload.comparison_choice
        if not payload.schedule or not check_comparison(owner.id, payload.schedule, payload.slots, choice,
                                                        request.app.state.settings):
            raise HTTPException(409, "比较方案已失效，请重新预览")
        choice_receipt = "comparison:" + sha256(choice.token.encode()).hexdigest()
        if db.get(SyncReceipt, (owner.id, choice_receipt)):
            raise HTTPException(409, "这次比较已确认，请重新比较")
    if payload.schedule:
        spec = payload.schedule
        fixed = calendar_blocks(db, owner, spec, payload.goals, {m.key for m in payload.events})
        if not validate(spec.model_copy(update={"busy": fixed}), payload.slots):
            raise HTTPException(409, "日历或排程约束已变化，请重新预览")
        tasks = {task.id: task for task in spec.tasks}
        mutations = {m.key: m for m in payload.events}
        for slot in payload.slots:
            mutation = mutations.get(f"event:{slot.id}")
            event = mutation.event if mutation else None
            if event is None:
                row = db.scalar(select(PlanEvent).where(PlanEvent.owner_user_id==owner.id,
                                                        PlanEvent.sync_key==f"event:{slot.id}", PlanEvent.deleted_at.is_(None)))
                if row is None or row.scheduled_date!=slot.date or not row.workout:
                    raise HTTPException(422, "确认日程缺少排程中的训练")
                workout = row.workout
                if workout.start_time.hour*60+workout.start_time.minute!=slot.minute or workout.duration_min!=tasks[slot.id].workout.durationMin:
                    raise HTTPException(422, "确认日程与排程不一致")
            elif event.date!=slot.date or event.workout.startTime!=f"{slot.minute//60:02d}:{slot.minute%60:02d}" or (
                event.workout.model_dump(exclude={"startTime"})!=tasks[slot.id].workout.model_dump(exclude={"startTime"})
            ):
                raise HTTPException(422, "确认日程与排程不一致")
    if len({g.id for g in payload.goals}) != len(payload.goals) or len({m.key for m in payload.events}) != len(payload.events):
        raise HTTPException(422, "目标或训练编号重复")
    if payload.sections is not None:
        current = {row.kind: row.revision for row in db.scalars(
            select(WorkspaceSection).where(WorkspaceSection.owner_user_id == owner.id)
        )}
        if any(current.get(k, 0) != payload.revisions.get(k, 0) for k in payload.sections):
            raise HTTPException(409, "账号数据已变化，请刷新覆盖预览")
        active_keys = set(db.scalars(select(PlanEvent.sync_key).where(
            PlanEvent.owner_user_id == owner.id, PlanEvent.deleted_at.is_(None))))
        if active_keys - {m.key for m in payload.events}:
            raise HTTPException(409, "账号日历已变化，请刷新覆盖预览")
        if "planning" in payload.sections or not (any(m.event for m in payload.events) or payload.goals
                                                or any(payload.sections.get(k) for k in ("chat", "suggestions", "templates"))):
            # Library/settings-only snapshots are checked by the app against installed defaults.
            if "planning" in payload.sections or not payload.sections.get("library") and not payload.sections.get("settings"):
                raise HTTPException(422, "游客数据为空或格式不正确")
        for goal in db.scalars(select(Goal).where(Goal.owner_user_id == owner.id, Goal.archived_at.is_(None))):
            if goal.id not in {g.id for g in payload.goals}:
                goal.archived_at = utc_now()
        for kind, value in payload.sections.items():
            save_section(db, owner.id, kind, value)
    retained_ids = {entry.id for entry in payload.goals}
    if section:
        removed_ids = {UUID(entry["id"]) for entry in section.payload if entry.get("status") != "draft"} - retained_ids
        if removed_ids:
            for goal in db.scalars(select(Goal).where(Goal.owner_user_id == owner.id, Goal.id.in_(removed_ids))):
                goal.archived_at = utc_now()
    old_links = {
        UUID(entry["id"]): {UUID(task) for task in entry.get("eventIds", [])}
        for entry in (section.payload if section else [])
    }
    previously_linked = {f"event:{task}" for tasks in old_links.values() for task in tasks}
    proposed_links = {f"event:{slot.id}" for slot in payload.slots}
    received = {mutation.key: mutation.event for mutation in payload.events}
    links = {}
    for entry in payload.goals:
        if entry.status == "draft":
            continue
        if not entry.goal or not set(entry.eventIds) <= {t.id for t in entry.tasks}:
            raise HTTPException(422, "目标任务与训练日程不一致")
        for task in list(entry.eventIds):
            key = f"event:{task}"
            if key in received:
                if received[key] is None:
                    raise HTTPException(422, "目标不能关联已删除的训练")
            elif not db.scalar(select(PlanEvent.id).where(
                PlanEvent.owner_user_id == owner.id, PlanEvent.sync_key == key, PlanEvent.deleted_at.is_(None)
            )):
                # A calendar deletion can leave a link in an older workspace snapshot.
                if task in old_links.get(entry.id, ()) and key not in proposed_links:
                    entry.eventIds.remove(task)
                    continue
                raise HTTPException(422, "目标关联的训练不存在，请重新预览")
            links[key] = task
        save_goal_rows(db, owner.id, entry)
    if proposed_links - links.keys():
        raise HTTPException(422, "排程中的训练没有关联目标任务")
    detached = previously_linked - links.keys()
    if detached:
        for row in db.scalars(select(PlanEvent).where(PlanEvent.owner_user_id==owner.id,
                                                    PlanEvent.sync_key.in_(detached))):
            row.goal_task_id = None
    for mutation in payload.events:
        changed = mutate(db, principal, mutation, commit=False)
        if changed.outcome != "applied":
            raise HTTPException(409, "日程已变化，请同步后重试")
        if changed.record:
            row = db.get(PlanEvent, changed.record.cloudId)
            if mutation.key in links:
                row.goal_task_id = links[mutation.key]
    save_section(db, owner.id, "planning", [g.model_dump(mode="json") for g in payload.goals])
    result = {"saved": True}
    db.add(SyncReceipt(owner_user_id=owner.id, mutation_id=token, fingerprint=digest, result=result))
    if choice_receipt:
        db.add(SyncReceipt(owner_user_id=owner.id, mutation_id=choice_receipt, fingerprint=digest, result=result))
    db.commit()
    if payload.comparison_choice:
        operation(request, "accepted", detail=payload.comparison_choice.id)
    return SuccessResponse(data=result)
