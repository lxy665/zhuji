"""Feedback-based rolling revisions. Preview never writes the calendar."""
from datetime import date, timedelta, UTC
from typing import Annotated, Literal
from uuid import UUID, uuid4, uuid5

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from app.api.accounts import Current, Db
from app.api.auth_schemas import Input
from app.api.goals import Availability, GoalInput
from app.api.planning import Guided, save_goal_rows, save_section
from app.api.sync_schemas import Event, Mutation
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import ExerciseItem, Goal, PlanEvent, PlanRevision, PlanSnapshot, TrainingFeedback, Workout, WorkspaceSection
from app.services.accounts import lock_principal, throttle
from app.services.insights import local_date
from app.services.operations import operation, solver_result
from app.services.plan_comparison import ChoiceId, CompareDays, compare
from app.services.planner import Busy, Schedule, Slot, SlotLimit, exercise_group, recovery, solve, validate
from app.services.sync import mutate, snapshot

router = APIRouter(prefix="/planning/replan", tags=["Rolling training revisions"])
WINDOW_DAYS = 14
Kind = Literal["missed", "partial", "fatigue", "availability", "deadline"]


class FeedbackInput(Input):
    id: UUID
    goal_id: UUID
    kind: Kind
    event_id: UUID | None = None
    notes: Annotated[str, Field(max_length=600)] = ""
    availability: Availability | None = None
    deadline: str | None = None


def owner_plan(db, owner_id, goal_id):
    goal = db.get(Goal, goal_id)
    section = db.get(WorkspaceSection, (owner_id, "planning"), with_for_update=True)
    if not goal or goal.owner_user_id != owner_id or goal.archived_at or section is None:
        raise HTTPException(404, "训练目标不存在")
    entry = next((g for g in section.payload if g["id"] == str(goal_id)), None)
    if not entry:
        raise HTTPException(404, "训练目标不存在")
    return section, Guided.model_validate(entry)


def stamp(owner, section):
    return [owner.sync_cursor, section.revision]


def records(db, owner_id, first, last, target):
    query = (select(PlanEvent).where(PlanEvent.owner_user_id == owner_id, PlanEvent.deleted_at.is_(None),
             (PlanEvent.scheduled_date.between(first, last)) | PlanEvent.goal_task_id.in_(target.eventIds))
             .options(selectinload(PlanEvent.workout).selectinload(Workout.items).selectinload(ExerciseItem.actual)))
    result = {}
    for row in db.scalars(query):
        work = row.workout
        if not work:
            continue
        items = work.items
        rec = snapshot(row, work, items, {i.id: i.actual for i in items if i.actual})
        if rec.event is not None:
            result[row.sync_key] = (row, rec)
    return result


def is_unstarted(event):
    return event.status == "pending" and not (
        event.actuals or event.completedAt or event.startedAt or event.actualDurationSec
    )


def slot_minute(event):
    h, m = map(int, event.workout.startTime.split(":"))
    return h * 60 + m


def format_minute(value):
    return f"{value // 60:02d}:{value % 60:02d}"


def workload(data, today, groups):
    by_day = {}
    group_days = {}
    for key, (_, rec) in data.items():
        e = rec.event
        if e.status not in ("done", "partial") or not today - timedelta(days=13) <= e.date <= today:
            continue
        group = groups.get(key) or exercise_group([item.action for item in e.workout.items])
        sets = sum(item.sets for item in (e.actuals or {}).values())
        day = by_day.setdefault(e.date, {"date": str(e.date), "sets": 0, "groups": set()})
        day["sets"] += sets
        if group:
            day["groups"].add(group)
            if sets > 0:
                load = group_days.setdefault(group, {})
                key_date = str(e.date)
                load[key_date] = load.get(key_date, 0) + sets
    day = today if today in by_day else today - timedelta(days=1)
    consecutive = 0
    while day in by_day:
        consecutive += 1
        day -= timedelta(days=1)
    return {
        "days": [{**value, "groups": sorted(value["groups"])} for _, value in sorted(by_day.items())],
        "consecutive": consecutive,
        "group_days": group_days,
        "recent_sets": sum(v["sets"] for k, v in by_day.items() if k >= today-timedelta(days=6)),
        "previous_sets": sum(v["sets"] for k, v in by_day.items() if k < today-timedelta(days=6)),
    }


def recovery_load(report, group, next_day, today):
    group_days = {date.fromisoformat(day): sets for day, sets in report["group_days"].get(group, {}).items()}
    first_recent = today - timedelta(days=6)
    recent_days = sorted(day for day in group_days if day >= first_recent)
    recent_sets = sum(group_days[day] for day in recent_days)
    previous_sets = sum(sets for day, sets in group_days.items() if day < first_recent)
    higher_load = (len(recent_days) >= 2 and previous_sets > 0 and
                   recent_sets >= previous_sets + 3 and recent_sets * 4 >= previous_sets * 5)
    close_sessions = any(day >= today - timedelta(days=2) and previous == day - timedelta(days=1)
                         for previous, day in zip(recent_days, recent_days[1:]))
    short_recovery = recovery(group) and (close_sessions or (
        bool(recent_days) and recent_days[-1] + timedelta(days=1) == next_day
    ))
    return recent_sets, previous_sets, higher_load and short_recovery


def brief(event):
    if not event:
        return None
    return {"date": str(event.date), "time": event.workout.startTime,
            "name": event.workout.name, "sets": sum(i.sets for i in event.workout.items)}


def build_proposal(payload, target, section, data, today, request=None):
    original = target.goal
    if not original or target.status != "active":
        raise HTTPException(409, "仅进行中的训练目标可以重新规划")
    profile = dict(target.profile or {})
    config = original
    if payload.kind == "availability":
        if not payload.availability:
            raise HTTPException(422, "请填写新的训练日和可用时间")
        config = original.model_copy(update={"availability": payload.availability})
        a = payload.availability
        profile.update(weekdays=a.weekdays, sessions=a.sessions_per_week, minutes=a.minutes_per_session,
                       weeklyMinutes=a.minutes_per_week, from_=a.start_time.strftime("%H:%M"),
                       to=a.end_time.strftime("%H:%M"), fixedStart=False)
        profile["from"] = profile.pop("from_")
    first = max(today + timedelta(days=1), original.start_date)
    if payload.kind == "deadline":
        config = GoalInput.model_validate({**original.model_dump(), "end_date": payload.deadline})
        profile.update(end_date=str(config.end_date), durationWeeks=None)
    last = min(today + timedelta(days=WINDOW_DAYS), config.end_date)
    task_by_id = {task.id: task for task in target.tasks}
    all_goals = [Guided.model_validate(entry) for entry in section.payload if entry.get("status") != "draft"]
    groups = {f"event:{t.id}": t.group for g in all_goals for t in g.tasks}
    silent = {f"event:{i}" for g in all_goals if g.status == "paused" for i in g.eventIds}
    linked = {i: data[f"event:{i}"][1].event for i in target.eventIds if f"event:{i}" in data}
    report = workload(data, today, groups)
    reasons = {"missed": "将漏训作为一场补练，原日期的记录保留。",
               "partial": "这场训练部分完成，按实际训练和恢复间隔检查后续安排。",
               "fatigue": "根据疲劳反馈、同部位实际训练量和场次间隔检查后续安排。",
               "availability": "用你更新的可训练日和时段重新安排窗口内的训练。",
               "deadline": "用你更新的目标结束日期重新安排接下来的训练。"}
    view = {"status": "infeasible", "kind": payload.kind, "reason": reasons[payload.kind],
            "message": "", "first": str(first), "last": str(last), "frozen": [], "changes": [],
            "evidence": report, "feedback": payload.notes, "actions": []}
    horizon = today + timedelta(days=WINDOW_DAYS)
    moving = {i for i, e in linked.items() if first <= e.date <= horizon and is_unstarted(e)}
    view["frozen"] = [{"id": str(i), "date": str(e.date), "name": e.workout.name}
                      for i, e in linked.items() if i not in moving]
    if first > horizon:
        earliest = first - timedelta(days=WINDOW_DAYS)
        return view | {"issue": "before_window",
                       "message": f"目标将于{first:%Y年%m月%d日}开始，最早可在{earliest:%Y年%m月%d日}预览调整。"}, {}
    if first > last:
        return view | {"issue": "past_deadline",
                       "message": f"目标期限截至{last:%Y年%m月%d日}，当前只调整明天起的训练。请选择新的结束日期后再预览。"}, {}
    if config.end_date < original.end_date and any(e.date > config.end_date and i not in moving
                                                     for i, e in linked.items()):
        return view | {"issue": "fixed_sessions",
                       "message": "新期限会排除已开始、有记录或在本次调整窗口之外的训练。请选择能保留这些场次的结束日期。"}, {}
    source = linked.get(payload.event_id)
    if payload.kind in ("missed", "partial"):
        eligible = source and (source.status == "partial" if payload.kind == "partial"
                               else payload.event_id in task_by_id and source.date <= today and (source.status == "skipped" or (source.date < today and is_unstarted(source))))
        if not eligible:
            return view | {"message": "请选一场属于这个目标的漏训或部分完成训练。"}, {}
    if payload.kind == "missed" and any(task.replacementFor == payload.event_id and task.id in linked for task in target.tasks):
        return view | {"message": "这条漏训已经安排过补练。可在版本记录中查看。"}, {}
    candidates = [task.model_copy(update={"workout": linked[task.id].workout, "required": True})
                  for task in target.tasks if task.id in moving]
    replacement = None
    if payload.kind == "missed":
        if len(target.tasks) >= 84:
            return view | {"message": "目标已达到场次上限，无法新增补练。可以调整已有的未开始训练。"}, {}
        template = task_by_id[payload.event_id]
        replacement = template.model_copy(update={"id": uuid5(payload.id, "makeup"), "workout": source.workout,
                                                  "required": True, "replacementFor": template.id})
        candidates.append(replacement)
    if not candidates:
        return view | {"issue": "no_pending", "message": "未来 14 天内没有可调整的未开始训练。请在目标日历查看下一场未开始的训练，等它进入调整窗口后再预览。"}, {}

    if payload.kind in ("fatigue", "partial"):
        fatigue = payload.kind == "fatigue"
        recent_group = next((group for day in reversed(report["days"]) for group in day["groups"]
                             if group not in ("cardio", "mobility")), None)
        hint = task_by_id.get(payload.event_id)
        preferred_group = hint.group if hint else (
            exercise_group([item.action for item in source.workout.items]) if source else recent_group
        )
        ordered = sorted(candidates, key=lambda task: (linked[task.id].date, slot_minute(linked[task.id])))
        chosen = next((task for task in ordered if task.group == preferred_group), ordered[0] if fatigue else None)
        if chosen:
            recent_sets, previous_sets, high_load = recovery_load(report, chosen.group, linked[chosen.id].date, today)
            reduction = (2 if high_load else 1) if fatigue else (1 if high_load else 0)
            if reduction:
                if high_load:
                    feedback = "疲劳反馈" if fatigue else "部分完成记录"
                    view["reason"] = (f"同部位最近 7 天实做 {recent_sets} 组，前 7 天为 {previous_sets} 组，近期场次间隔也偏短。"
                                      f"结合{feedback}，建议下一场每个动作最多减 {reduction} 组，至少保留 1 组。")
                else:
                    view["reason"] = "根据你的疲劳反馈，建议下次训练每个动作减 1 组，至少保留 1 组。"
                items = [item.model_copy(update={"sets": max(1, item.sets - reduction)}) for item in chosen.workout.items]
                if any(old.sets != new.sets for old, new in zip(chosen.workout.items, items)):
                    changed = chosen.model_copy(update={"workout": chosen.workout.model_copy(update={"items": items})})
                    candidates = [changed if task.id == chosen.id else task for task in candidates]
                elif fatigue:
                    return view | {"status": "no_change", "reason": "已根据疲劳反馈核对下一场的组数。",
                                   "message": "下一场已经是每个动作一组。可改为调整训练日期或时段。"}, {}
                else:
                    view["reason"] = "近期同部位训练量增加且场次间隔偏短。下一场已是每个动作一组，继续检查排程。"

    limits = {}
    pending_ids = {t.id for t in candidates}
    for task in candidates:
        external = [linked[i].date for i in task.prerequisites if i not in pending_ids and i in linked]
        protected_next = [linked[t.id].date for t in target.tasks if t.id in linked and t.id not in moving and task.id in t.prerequisites]
        if any(i not in pending_ids and i not in linked for i in task.prerequisites):
            return view | {"message": "有前置训练已不在日历。请在目标中检查关联训练后重试。"}, {}
        if external or protected_next:
            limits[task.id] = SlotLimit(after=max(external, default=None), before=min(protected_next, default=None))
    busy = [Busy(date=e.date, minute=slot_minute(e), duration=min(1440, e.workout.durationMin),
                 group=groups.get(key) or exercise_group([item.action for item in e.workout.items]))
            for key, (_, rec) in data.items() if (e := rec.event).status != "skipped"
            and key not in {f"event:{i}" for i in moving}
            and (key not in silent or e.status in ("done", "partial"))]
    spec = Schedule(goal=config.model_copy(update={"start_date": first, "end_date": last}),
                    tasks=[t.model_copy(update={"prerequisites": [i for i in t.prerequisites if i in pending_ids]}) for t in candidates],
                    preferred=[Slot(id=i, date=linked[i].date, minute=slot_minute(linked[i])) for i in sorted(moving)],
                    busy=busy, fixed_start=bool(profile.get("fixedStart")), minimize_changes=True, limits=limits)
    result = solve(spec)
    if request is not None:
        solver_result(request, result, len(spec.tasks))
    view["solver"] = result["raw_status"]
    if not result["valid"]:
        return view | {"status": "timeout" if result["status"] == "UNKNOWN" else "infeasible",
                       "message": ("这次排程用时较长。可以重新预览，或增加可训练的日期和时段。" if result["status"] == "UNKNOWN"
                                   else "现有训练日、时段和恢复间隔无法同时容纳这些场次。可以增加可训练的日期、放宽时段，或调整结束日期。")}, {}
    if not validate(spec, result["slots"]):
        return view | {"message": "调整草案未通过约束校验。请重新预览。"}, {}
    return materialize(view, target, config, profile, spec, linked, result["slots"])


def materialize(view, target, config, profile, spec, linked, proposed_slots):
    view = {**view, "changes": [], "can_compare": True}
    task_by_id = {task.id: task for task in target.tasks}
    before, after = {}, {}
    slots = {slot.id: slot for slot in proposed_slots}
    tasks = {task.id: task for task in spec.tasks}
    for id, slot in slots.items():
        key = f"event:{id}"
        old = linked.get(id)
        workout = tasks[id].workout.model_copy(update={"startTime": format_minute(slot.minute)})
        new = (old.model_copy(update={"date": slot.date, "workout": workout}) if old is not None else
               Event(date=slot.date, status="pending", workout=workout, createdAt=utc_now().replace(tzinfo=UTC)))
        if old == new:
            continue
        before[key] = old.model_dump(mode="json") if old else None
        after[key] = new.model_dump(mode="json")
        view["changes"].append({"id": str(id), "before": brief(old), "after": brief(new)})
    ids = [*target.eventIds, *(task_id for task_id in slots if task_id not in target.eventIds)]
    for id in tasks:
        known = task_by_id.get(id)
        workout = tasks[id].workout
        if known:
            task_by_id[id] = known.model_copy(update={"workout": workout})
        else:
            task_by_id[id] = tasks[id]
    updated = target.model_copy(update={"goal": config, "profile": profile, "tasks": list(task_by_id.values()), "eventIds": ids})
    payloads = {"before": before, "after": after,
                "original_goal": target.model_dump(mode="json", exclude={"messages"}),
                "updated_goal": updated.model_dump(mode="json", exclude={"messages"}),
                "schedule": spec.model_dump(mode="json"),
                "slots": [slot.model_dump(mode="json") for slot in proposed_slots]}
    if not after and config == target.goal:
        return view | {"status": "no_change", "message": "当前安排已经符合这些条件，可以继续原计划。"}, payloads
    return view | {"status": "pending", "message": "已通过训练日、时长、冲突和恢复间隔校验。"}, payloads


def present(row, view):
    return {"id": row.id, "version": row.version, "created_at": row.created_at.replace(tzinfo=UTC), **view}


@router.post("/preview")
def preview(payload: FeedbackInput, principal: Current, db: Db, request: Request):
    owner = lock_principal(db, principal)
    section, target = owner_plan(db, owner.id, payload.goal_id)
    previous = db.get(PlanRevision, payload.id)
    body = payload.model_dump(mode="json")
    if previous:
        feedback = db.get(TrainingFeedback, payload.id)
        if previous.owner_user_id != owner.id or not feedback or feedback.details != body:
            raise HTTPException(409, "此反馈编号已使用")
        operation(request, skip=True)
        return SuccessResponse(data=present(previous, previous.snapshot.payload["view"]))
    today = local_date(utc_now())
    entries = records(db, owner.id, today-timedelta(days=13), today+timedelta(days=21), target)
    try:
        view, details = build_proposal(payload, target, section, entries, today, request)
    except ValueError as failure:
        raise HTTPException(422, "训练日期或可用时段无效，请调整后重试") from failure
    version = db.scalar(select(func.max(PlanRevision.version)).where(PlanRevision.owner_user_id == owner.id,
                       PlanRevision.goal_id == target.id)) or 0
    item = PlanRevision(id=payload.id, owner_user_id=owner.id, goal_id=target.id, version=version+1, operations=view["changes"])
    db.add(TrainingFeedback(id=payload.id, owner_user_id=owner.id, goal_id=target.id, kind=payload.kind, details=body))
    db.add(item)
    db.flush()
    db.add(PlanSnapshot(owner_user_id=owner.id, plan_revision_id=item.id,
                        payload={"view": view, "details": details, "base": stamp(owner, section), "day": str(today)}))
    answer = present(item, view)
    db.commit()
    outcome = view.get("issue", view["status"])
    if outcome == "infeasible":
        outcome = getattr(request.state, "operation_solver", ("blocked",))[0]
        if outcome == "feasible":
            outcome = "failed"
    operation(request, outcome, resource_id=item.id)
    return SuccessResponse(data=answer)


@router.get("/{goal_id}")
def history(goal_id: UUID, principal: Current, db: Db, response: Response):
    owner_plan(db, principal.user.id, goal_id)
    rows = db.scalars(select(PlanRevision).where(PlanRevision.owner_user_id == principal.user.id,
                      PlanRevision.goal_id == goal_id).options(selectinload(PlanRevision.snapshot))
                      .order_by(PlanRevision.version.desc()).limit(30))
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data={"items": [present(row, row.snapshot.payload["view"]) for row in rows
                                            if row.snapshot and "view" in row.snapshot.payload]})


def undo_conflict(version, event, reason):
    raise HTTPException(409, f"无法撤销版本 {version}。「{event.workout.name}」"
                            f"（{event.date} {event.workout.startTime}）{reason}。本次未撤销任何版本。")


def check_restored_slot(version, key, event, calendar, groups, silent):
    start = slot_minute(event)
    group = groups.get(key) or exercise_group([item.action for item in event.workout.items])
    for other_key, other in calendar.items():
        if other_key == key or other.status == "skipped" or (
            other_key in silent and other.status not in ("done", "partial")
        ):
            continue
        other_start = slot_minute(other)
        if event.date == other.date and start < other_start + other.workout.durationMin and (
            other_start < start + event.workout.durationMin
        ):
            undo_conflict(version, event, f"与「{other.workout.name}」时间重叠")
        other_group = groups.get(other_key) or exercise_group([item.action for item in other.workout.items])
        if recovery(group) and group == other_group and abs((event.date - other.date).days) <= 1:
            undo_conflict(version, event, f"与「{other.workout.name}」的恢复间隔不足")


def undo_chain(db, principal, owner, section, target, item, today):
    rows = db.scalars(select(PlanRevision).where(
        PlanRevision.owner_user_id == owner.id, PlanRevision.goal_id == target.id,
        PlanRevision.version >= item.version,
    ).options(selectinload(PlanRevision.snapshot)).order_by(PlanRevision.version.desc()))
    chain = [row for row in rows if row.snapshot and row.snapshot.payload["view"]["status"] == "accepted"]
    dates = [date.fromisoformat(event["date"]) for row in chain
             for side in ("before", "after") for event in row.snapshot.payload["details"][side].values() if event]
    entries = records(db, owner.id, min(dates, default=today)-timedelta(days=1),
                      max(dates, default=today)+timedelta(days=1), target)
    calendar = {key: record.event for key, (_, record) in entries.items()}
    initial = dict(calendar)
    touched = set()
    other_goals = [Guided.model_validate(goal) for goal in section.payload
                   if goal.get("status") != "draft" and goal["id"] != str(target.id)]
    silent = {f"event:{event_id}" for goal in other_goals if goal.status == "paused" for event_id in goal.eventIds}
    projected = target
    for row in chain:
        details = row.snapshot.payload["details"]
        before = {key: Event.model_validate(value) if value else None for key, value in details["before"].items()}
        after = {key: Event.model_validate(value) if value else None for key, value in details["after"].items()}
        for key, previous in before.items():
            current = calendar.get(key)
            reference = current or after[key] or previous
            if current and not is_unstarted(current):
                undo_conflict(row.version, current, "已开始、已有实际记录或已标记完成或跳过")
            if (current and current.date <= today) or (previous and previous.date <= today):
                undo_conflict(row.version, previous if previous and previous.date <= today else current,
                              "的训练日期已到或已过")
            if current != after[key]:
                undo_conflict(row.version, reference, "在接受调整后已被修改或删除")
        updated_goal = Guided.model_validate(details["updated_goal"])
        if projected.model_dump(mode="json", exclude={"messages"}) != updated_goal.model_dump(mode="json", exclude={"messages"}):
            raise HTTPException(409, f"无法撤销版本 {row.version}。训练目标的条件或任务已有其他修改。本次未撤销任何版本。")
        projected = Guided.model_validate({**details["original_goal"], "messages": target.messages})
        for key, previous in before.items():
            if previous:
                calendar[key] = previous
            else:
                calendar.pop(key, None)
        groups = {f"event:{task.id}": task.group for goal in [*other_goals, projected] for task in goal.tasks}
        for key, previous in before.items():
            current = after[key]
            if previous and (not current or previous.date != current.date or
                             slot_minute(previous) != slot_minute(current) or
                             previous.workout.durationMin != current.workout.durationMin):
                check_restored_slot(row.version, key, previous, calendar, groups, silent)
        touched.update(before)

    save_goal_rows(db, owner.id, projected)
    for index, key in enumerate(sorted(touched)):
        event = calendar.get(key)
        if event != initial.get(key):
            apply_replan_event(db, principal, owner.id, item.id, "undo", index, key, event)
    goals = [projected.model_dump(mode="json") if goal["id"] == str(target.id) else goal for goal in section.payload]
    save_section(db, owner.id, "planning", goals)
    undone_ids = [str(row.id) for row in chain]
    at = utc_now().replace(tzinfo=UTC).isoformat()
    for row in chain:
        stored = dict(row.snapshot.payload)
        view = stored["view"]
        stored["view"] = {**view, "status": "undone",
                          "actions": [*view["actions"], {"action": "undo", "at": at}],
                          "undone_ids": undone_ids if row.id == item.id else [str(row.id)]}
        row.snapshot.payload = stored
    answer = present(item, item.snapshot.payload["view"])
    db.commit()
    return SuccessResponse(data=answer)


def apply_replan_event(db, principal, owner_id, revision_id, action, index, key, event):
    row = db.scalar(select(PlanEvent).where(PlanEvent.owner_user_id == owner_id, PlanEvent.sync_key == key)
                    .with_for_update())
    result = mutate(db, principal, Mutation(mutationId=f"replan:{revision_id}:{action}:{index}", key=key,
                    expectedVersion=row.sync_version if row else 0, event=event), commit=False)
    if result.outcome != "applied":
        name = event.workout.name if event else (row.workout.name if row and row.workout else key)
        raise HTTPException(409, f"「{name}」有新的修改，本次操作未完成。")
    if result.record:
        saved = db.get(PlanEvent, result.record.cloudId)
        saved.goal_task_id = UUID(key.removeprefix("event:")) if event else None
        saved.plan_revision_id = revision_id


@router.post("/{goal_id}/{revision_id}/compare")
def compare_revision(goal_id: UUID, revision_id: UUID, payload: CompareDays,
                     principal: Current, db: Db, request: Request):
    throttle(db, "replan_compare", str(principal.user.id), 12)
    owner = lock_principal(db, principal)
    section, target = owner_plan(db, owner.id, goal_id)
    item = db.get(PlanRevision, revision_id)
    if not item or item.owner_user_id != owner.id or item.goal_id != goal_id or not item.snapshot:
        raise HTTPException(404, "调整版本不存在")
    stored = dict(item.snapshot.payload)
    today = local_date(utc_now())
    if (stored["view"]["status"] not in ("pending", "no_change") or not stored.get("details", {}).get("schedule")
            or stored["base"] != stamp(owner, section) or stored["day"] != str(today)):
        raise HTTPException(409, "日历、草案或训练日期已有变化，请重新预览")
    base = stored["details"]
    spec = Schedule.model_validate(base["schedule"])
    baseline = [Slot.model_validate(slot) for slot in base["slots"]]
    try:
        report = compare(spec, baseline, payload.preferred_days)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    entries = records(db, owner.id, today-timedelta(days=13), today+timedelta(days=21), target)
    linked = {key: entries[f"event:{key}"][1].event for key in target.eventIds if f"event:{key}" in entries}
    updated = Guided.model_validate(base["updated_goal"])
    variants = {}
    for candidate in report["candidates"]:
        if candidate["id"] == "default":
            view, details = stored["view"], base
        else:
            view, details = materialize(stored["view"], target, updated.goal, updated.profile, spec, linked, candidate["slots"])
        candidate["changes"] = view["changes"]
        candidate["actionable"] = view["status"] == "pending"
        variants[candidate["id"]] = {"view": view, "details": details}
    token = str(uuid4())
    stored["comparison"] = {"token": token, "variants": variants}
    report["token"] = token
    item.snapshot.payload = stored
    db.commit()
    operation(request, report["status"], resource_id=item.id)
    return SuccessResponse(data=report)


class ChooseCandidate(Input):
    candidate_id: ChoiceId | None = None
    candidate_token: UUID | None = None


@router.post("/{goal_id}/{revision_id}/{action}")
def decide(goal_id: UUID, revision_id: UUID, action: Literal["accept", "reject", "undo"],
           principal: Current, db: Db, request: Request, payload: ChooseCandidate | None = None):
    owner = lock_principal(db, principal)
    section, target = owner_plan(db, owner.id, goal_id)
    item = db.get(PlanRevision, revision_id)
    if not item or item.owner_user_id != owner.id or item.goal_id != goal_id or not item.snapshot:
        raise HTTPException(404, "调整版本不存在")
    stored = dict(item.snapshot.payload)
    view = dict(stored["view"])
    status = {"accept": "accepted", "reject": "rejected", "undo": "undone"}[action]
    candidate_id = payload.candidate_id if payload and action == "accept" else None
    token = str(payload.candidate_token) if candidate_id and payload.candidate_token else None
    if view["status"] == status:
        if candidate_id and stored.get("chosen") != [token, candidate_id]:
            raise HTTPException(409, "这个版本已应用另一套方案")
        operation(request, skip=True)
        return SuccessResponse(data=present(item, view))
    if candidate_id and view["status"] in ("pending", "no_change"):
        comparison = stored.get("comparison", {})
        variant = comparison.get("variants", {}).get(candidate_id)
        if not token or token != comparison.get("token") or not variant or variant["view"]["status"] != "pending":
            raise HTTPException(409, "这套方案不可应用，请重新比较")
        view = dict(variant["view"])
        stored["details"] = variant["details"]
        stored["chosen"] = [token, candidate_id]
        view["selected_candidate"] = candidate_id
    if view["status"] != ("accepted" if action == "undo" else "pending"):
        raise HTTPException(409, "这份调整的状态已经改变，请刷新版本记录")
    if action == "undo":
        answer = undo_chain(db, principal, owner, section, target, item, local_date(utc_now()))
        operation(request, status, resource_id=item.id)
        return answer
    if action == "accept":
        today = local_date(utc_now())
        if stored["base"] != stamp(owner, section):
            raise HTTPException(409, "日历或目标已更新。请同步后重做预览，以保留新的训练记录。")
        if stored["day"] != str(today):
            raise HTTPException(409, "训练日期已变化，请重新生成预览")
        changes = stored["details"]
        proposed = Guided.model_validate({**changes["updated_goal"], "messages": target.messages})
        if not validate(Schedule.model_validate(changes["schedule"]),
                        [Slot.model_validate(x) for x in changes["slots"]]):
            raise HTTPException(409, "草案未通过排程校验，请重新预览")
        save_goal_rows(db, owner.id, proposed)
        for index, (key, document) in enumerate(changes["after"].items()):
            apply_replan_event(db, principal, owner.id, revision_id, action, index, key,
                               Event.model_validate(document) if document else None)
        goals = [proposed.model_dump(mode="json") if g["id"] == str(goal_id) else g for g in section.payload]
        save_section(db, owner.id, "planning", goals)
    view["status"] = status
    view["actions"] = [*view["actions"], {"action": action, "at": utc_now().replace(tzinfo=UTC).isoformat()}]
    stored["view"] = view
    stored.pop("comparison", None)
    item.operations = view["changes"]
    item.snapshot.payload = stored
    answer = present(item, view)
    db.commit()
    operation(request, status, resource_id=item.id, detail=candidate_id)
    return SuccessResponse(data=answer)
