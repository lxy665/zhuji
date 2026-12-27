from datetime import UTC, date
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.api.admin_schemas import (
    AccountDetail, AccountRow, Movement, MovementActual, Page, TrainingDetail, TrainingRow,
)
from app.models import ExerciseItem, PlanEvent, User, Workout
from app.services.accounts import masked_email

USER_ORDER = {
    "recent": (User.created_at.desc(), User.id.desc()),
    "oldest": (User.created_at.asc(), User.id.asc()),
    "email": (func.substring_index(User.email, "@", -1).asc(), func.left(User.email, 1).asc(), User.id.asc()),
}
USER_STATUS = {
    "active": (User.archived_at.is_(None), User.disabled_at.is_(None)),
    "archived": (User.archived_at.is_not(None),),
    "disabled": (User.archived_at.is_(None), User.disabled_at.is_not(None)),
}
TRAINING_ORDER = {
    "recent": (PlanEvent.scheduled_date.desc(), PlanEvent.id.desc()),
    "oldest": (PlanEvent.scheduled_date.asc(), PlanEvent.id.asc()),
}


def account_row(user: User) -> AccountRow:
    return AccountRow(
        id=user.id, email=masked_email(user.email), role=user.role, status=user.status,
        created_at=user.created_at.replace(tzinfo=UTC),
    )


def account_page(db: Session, page: int, size: int, query: str, role: str | None,
                 status: str | None, sort: str) -> Page[AccountRow]:
    filters = []
    term = query.strip()
    if term:
        try:
            user_id = UUID(term)
        except ValueError:
            domain = term.removeprefix("@")
            filters.append(User.email.endswith("@" + domain, autoescape=True))
        else:
            filters.append(User.id == user_id)
    if role:
        filters.append(User.role == role)
    if status:
        filters.extend(USER_STATUS[status])
    total = db.scalar(select(func.count()).select_from(User).where(*filters)) or 0
    users = db.scalars(
        select(User).where(*filters).order_by(*USER_ORDER[sort]).offset((page - 1) * size).limit(size)
    )
    return Page[AccountRow](items=[account_row(user) for user in users], page=page, page_size=size, total=total)


def account_detail(db: Session, user_id: UUID) -> AccountDetail | None:
    user = db.get(User, user_id)
    if user is None:
        return None
    count = db.scalar(select(func.count()).select_from(PlanEvent).where(
        PlanEvent.owner_user_id == user_id, PlanEvent.deleted_at.is_(None),
    )) or 0
    return AccountDetail(
        **account_row(user).model_dump(), updated_at=user.updated_at.replace(tzinfo=UTC), training_count=count,
    )


def training_row(event: PlanEvent, email: str, title: str | None) -> TrainingRow:
    return TrainingRow(
        id=event.id, owner_id=event.owner_user_id, owner_email=masked_email(email),
        date=event.scheduled_date, title=title or "未命名训练", status=event.status,
        actual_duration_sec=event.actual_duration_sec,
    )


def training_page(db: Session, page: int, size: int, owner: UUID | None, status: str | None,
                  start: date | None, end: date | None, sort: str) -> Page[TrainingRow]:
    filters = [PlanEvent.deleted_at.is_(None)]
    if owner:
        filters.append(PlanEvent.owner_user_id == owner)
    if status:
        filters.append(PlanEvent.status == status)
    if start:
        filters.append(PlanEvent.scheduled_date >= start)
    if end:
        filters.append(PlanEvent.scheduled_date <= end)
    total = db.scalar(select(func.count()).select_from(PlanEvent).where(*filters)) or 0
    rows = db.execute(
        select(PlanEvent, User.email, Workout.name).join(User, User.id == PlanEvent.owner_user_id)
        .outerjoin(Workout, (Workout.plan_event_id == PlanEvent.id) &
                   (Workout.owner_user_id == PlanEvent.owner_user_id) & Workout.deleted_at.is_(None))
        .where(*filters).order_by(*TRAINING_ORDER[sort]).offset((page - 1) * size).limit(size)
    )
    return Page[TrainingRow](items=[training_row(*row) for row in rows], page=page, page_size=size, total=total)


def training_detail(db: Session, event_id: UUID) -> TrainingDetail | None:
    found = db.execute(
        select(PlanEvent, User.email).join(User, User.id == PlanEvent.owner_user_id)
        .where(PlanEvent.id == event_id, PlanEvent.deleted_at.is_(None))
        .options(selectinload(PlanEvent.workout).selectinload(Workout.items).selectinload(ExerciseItem.actual))
    ).one_or_none()
    if found is None:
        return None
    event, email = found
    workout = event.workout
    if workout is not None and workout.deleted_at is not None:
        workout = None
    movements = []
    for item in workout.items if workout else ():
        if item.deleted_at is not None:
            continue
        actual = item.actual
        movements.append(Movement(
            action=item.action, mode=item.mode, sets=item.sets, reps=item.reps,
            target_sec=item.target_sec, rest_sec=item.rest_sec, weight_kg=item.weight_kg,
            actual=MovementActual(
                sets=actual.sets, reps=actual.reps, weight_kg=actual.weight_kg, seconds=actual.seconds,
            ) if actual else None,
        ))
    return TrainingDetail(
        **training_row(event, email, workout.name if workout else None).model_dump(),
        start_time=workout.start_time.strftime("%H:%M") if workout else None,
        duration_min=workout.duration_min if workout else None,
        completed_at=event.completed_at.replace(tzinfo=UTC) if event.completed_at else None,
        movements=movements,
    )
