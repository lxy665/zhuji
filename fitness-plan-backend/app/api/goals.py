"""Manual training goals and links to existing training sessions."""
from datetime import date, time
from graphlib import CycleError, TopologicalSorter
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException
from pydantic import Field, StringConstraints, model_validator
from sqlalchemy import select

from app.api.accounts import Current, Db
from app.api.auth_schemas import Input
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import Goal, GoalConstraint, Phase, PlanEvent, Task, WorkspaceSection
from app.services.accounts import lock_principal

router = APIRouter(prefix="/goals", tags=["Training goals"])
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Status = Literal["active", "paused", "ended"]
CONSTRAINT_KIND = "training_availability_v1"


class Availability(Input):
    weekdays: Annotated[list[Annotated[int, Field(ge=1, le=7)]], Field(min_length=1, max_length=7)]
    start_time: time
    end_time: time
    sessions_per_week: Annotated[int, Field(ge=1, le=7)]
    minutes_per_session: Annotated[int, Field(ge=1, le=240)]
    minutes_per_week: Annotated[int, Field(ge=1, le=1680)]
    level: Literal["beginner", "intermediate", "advanced"]
    equipment: Annotated[str, Field(max_length=500)] = ""
    restrictions: Annotated[str, Field(max_length=500)] = ""

    @model_validator(mode="after")
    def feasible_budget(self):
        if len(set(self.weekdays)) != len(self.weekdays) or self.sessions_per_week > len(self.weekdays):
            raise ValueError("每周训练次数应小于或等于可训练天数")
        window = (self.end_time.hour - self.start_time.hour) * 60 + self.end_time.minute - self.start_time.minute
        if self.start_time.tzinfo or self.end_time.tzinfo or window < self.minutes_per_session:
            raise ValueError("训练时段须在同一天，且能容纳单次训练")
        if self.sessions_per_week * self.minutes_per_session > self.minutes_per_week:
            raise ValueError("每周时长预算不足以安排这些训练")
        return self


class GoalInput(Input):
    title: Title
    description: Annotated[str, Field(max_length=1500)] = ""
    start_date: date
    end_date: date
    status: Status = "active"
    availability: Availability

    @model_validator(mode="after")
    def valid_dates(self):
        if not 0 <= (self.end_date - self.start_date).days <= 730:
            raise ValueError("结束日期须在开始日期之后两年内")
        return self


class PhaseInput(Input):
    id: UUID | None = None
    title: Title


class TaskInput(PhaseInput):
    phase_id: UUID
    estimated_minutes: Annotated[int, Field(ge=1, le=240)]
    priority: Literal["low", "medium", "high"] = "medium"
    prerequisites: Annotated[list[UUID], Field(max_length=100)] = Field(default_factory=list)
    completion_criteria: Annotated[str, Field(max_length=500)] = ""


class TrainingLink(Input):
    task_id: UUID
    event_id: UUID
    linked: bool = True


def get_goal(db: Db, owner: UUID, goal_id: UUID, *, lock: bool = False) -> Goal:
    query = select(Goal).where(Goal.id == goal_id, Goal.owner_user_id == owner, Goal.archived_at.is_(None))
    goal = db.scalar(query.with_for_update() if lock else query)
    if not goal:
        raise HTTPException(404, "未找到训练目标")
    return goal


def goal_detail(db: Db, goal: Goal) -> dict:
    constraint = next((row for row in goal.constraints if row.kind == CONSTRAINT_KIND), None)
    events = db.scalars(select(PlanEvent).where(
        PlanEvent.owner_user_id == goal.owner_user_id, PlanEvent.deleted_at.is_(None),
        PlanEvent.goal_task_id.in_([task.id for phase in goal.phases for task in phase.tasks]),
    ))
    linked: dict[UUID, list[dict]] = {}
    for event in events:
        linked.setdefault(event.goal_task_id, []).append({
            "id": event.id, "date": event.scheduled_date, "status": event.status,
        })

    def task_data(task: Task) -> dict:
        training = linked.get(task.id, [])
        states = {item["status"] for item in training}
        status = "done" if states == {"done"} else "partial" if states & {"done", "partial"} else "pending"
        return {"id": task.id, "goal_id": goal.id, "phase_id": task.phase_id, "title": task.title,
                "estimated_minutes": task.duration_min, "priority": task.priority,
                "prerequisites": task.prerequisites or [], "completion_criteria": task.completion_criteria,
                "status": status, "training": training}

    return {"id": goal.id, "title": goal.title, "description": goal.description or "",
            "start_date": goal.start_date, "end_date": goal.end_date, "status": goal.status,
            "availability": constraint.settings if constraint else None,
            "phases": [{"id": phase.id, "title": phase.title, "tasks": [task_data(task) for task in phase.tasks]}
                       for phase in goal.phases]}


def save_goal(db: Db, owner: UUID, goal: Goal, payload: GoalInput) -> dict:
    for key, value in payload.model_dump(exclude={"availability"}).items():
        setattr(goal, key, value)
    db.add(goal)
    db.flush()
    constraint = next((row for row in goal.constraints if row.kind == CONSTRAINT_KIND), None)
    settings = payload.availability.model_dump(mode="json")
    if constraint:
        constraint.settings = settings
    else:
        db.add(GoalConstraint(owner_user_id=owner, goal_id=goal.id, kind=CONSTRAINT_KIND, settings=settings))
    db.flush()
    db.expire(goal, ["constraints"])
    result = goal_detail(db, goal)
    db.commit()
    return result


@router.get("")
def list_goals(db: Db, principal: Current) -> SuccessResponse[list[dict]]:
    rows = db.scalars(select(Goal).where(Goal.owner_user_id == principal.user.id, Goal.archived_at.is_(None))
                      .order_by(Goal.created_at.desc(), Goal.id))
    return SuccessResponse(data=[
        {"id": goal.id, "title": goal.title, "status": goal.status,
         "start_date": goal.start_date, "end_date": goal.end_date} for goal in rows
    ])


@router.get("/{goal_id}")
def detail(goal_id: UUID, db: Db, principal: Current) -> SuccessResponse[dict]:
    return SuccessResponse(data=goal_detail(db, get_goal(db, principal.user.id, goal_id)))


@router.post("", status_code=201)
def create(payload: GoalInput, db: Db, principal: Current) -> SuccessResponse[dict]:
    owner = principal.user.id
    return SuccessResponse(data=save_goal(db, owner, Goal(owner_user_id=owner), payload))


@router.post("/{goal_id}")
def update(goal_id: UUID, payload: GoalInput, db: Db, principal: Current) -> SuccessResponse[dict]:
    owner = principal.user.id
    return SuccessResponse(data=save_goal(db, owner, get_goal(db, owner, goal_id, lock=True), payload))


@router.post("/{goal_id}/remove")
def remove(goal_id: UUID, db: Db, principal: Current) -> SuccessResponse[dict]:
    owner = lock_principal(db, principal).id
    section = db.get(WorkspaceSection, (owner, "planning"))
    if section and any(entry.get("id") == str(goal_id) for entry in section.payload):
        raise HTTPException(409, "请从「我的训练目标」删除该目标")
    goal = get_goal(db, owner, goal_id, lock=True)
    task_ids = [task.id for phase in goal.phases for task in phase.tasks]
    if task_ids:
        for event in db.scalars(select(PlanEvent).where(
            PlanEvent.owner_user_id == owner, PlanEvent.goal_task_id.in_(task_ids)
        )):
            event.goal_task_id = None
    goal.archived_at = utc_now()
    db.commit()
    return SuccessResponse(data={"removed": True})


@router.post("/{goal_id}/phases")
def save_phase(goal_id: UUID, payload: PhaseInput, db: Db, principal: Current) -> SuccessResponse[dict]:
    owner = principal.user.id
    goal = get_goal(db, owner, goal_id, lock=True)
    phases = goal.phases
    if payload.id:
        phase = next((row for row in phases if row.id == payload.id), None)
        if not phase:
            raise HTTPException(404, "未找到训练阶段")
        phase.title = payload.title
    else:
        position = phases[-1].position + 1 if phases else 0
        db.add(Phase(owner_user_id=owner, goal_id=goal.id, title=payload.title, position=position))
    db.flush()
    db.expire(goal, ["phases"])
    result = goal_detail(db, goal)
    db.commit()
    return SuccessResponse(data=result)


@router.post("/{goal_id}/tasks")
def save_task(goal_id: UUID, payload: TaskInput, db: Db, principal: Current) -> SuccessResponse[dict]:
    owner = principal.user.id
    goal = get_goal(db, owner, goal_id, lock=True)
    phase = next((row for row in goal.phases if row.id == payload.phase_id), None)
    if not phase:
        raise HTTPException(404, "未找到训练阶段")
    tasks = {str(task.id): task.prerequisites or [] for row in goal.phases for task in row.tasks}
    required = [str(value) for value in payload.prerequisites]
    if len(set(required)) != len(required) or any(value not in tasks for value in required):
        raise HTTPException(422, "前置任务须属于同一目标，且不能重复")
    if payload.id:
        task = next((row for row in phase.tasks if row.id == payload.id), None)
        if not task:
            raise HTTPException(404, "未找到训练任务")
    else:
        position = phase.tasks[-1].position + 1 if phase.tasks else 0
        task = Task(id=uuid4(), owner_user_id=owner, phase_id=phase.id, position=position)
    tasks[str(task.id)] = required
    try:
        tuple(TopologicalSorter(tasks).static_order())
    except CycleError:
        raise HTTPException(422, "前置任务不能形成循环") from None
    task.title = payload.title
    task.duration_min = payload.estimated_minutes
    task.priority = payload.priority
    task.prerequisites = required
    task.completion_criteria = payload.completion_criteria
    db.add(task)
    db.flush()
    db.expire(phase, ["tasks"])
    result = goal_detail(db, goal)
    db.commit()
    return SuccessResponse(data=result)


@router.post("/{goal_id}/training-links")
def link_training(goal_id: UUID, payload: TrainingLink, db: Db, principal: Current) -> SuccessResponse[dict]:
    owner = principal.user.id
    goal = get_goal(db, owner, goal_id, lock=True)
    if all(task.id != payload.task_id for phase in goal.phases for task in phase.tasks):
        raise HTTPException(404, "未找到训练任务")
    event = db.scalar(select(PlanEvent).where(PlanEvent.id == payload.event_id, PlanEvent.owner_user_id == owner,
                                            PlanEvent.deleted_at.is_(None)).with_for_update())
    if not event:
        raise HTTPException(404, "未找到已同步的训练日程")
    if payload.linked and event.goal_task_id not in (None, payload.task_id):
        raise HTTPException(409, "该训练已关联其他任务，请先解除原关联")
    if payload.linked:
        event.goal_task_id = payload.task_id
    elif event.goal_task_id == payload.task_id:
        event.goal_task_id = None
    db.flush()
    result = goal_detail(db, goal)
    db.commit()
    return SuccessResponse(data=result)
