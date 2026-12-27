from datetime import UTC, time
from hashlib import sha256
import json
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.api.sync_schemas import Actual, Event, Item, Mutation, MutationResult, Page, Record, WorkoutPayload
from app.core.security import utc_now
from app.models import ActualEntry, ExerciseItem, Goal, Phase, PlanEvent, SyncReceipt, Task, Workout
from app.services.accounts import Principal, lock_principal


def item_snapshot(item: ExerciseItem) -> Item:
    return Item(
        id=item.client_key or item.id.hex, action=item.action, mode=item.mode, sets=item.sets,
        reps=item.reps, targetSec=item.target_sec, restSec=item.rest_sec,
        weightKg=float(item.weight_kg) if item.weight_kg is not None else None, note=item.note,
    )


def snapshot(row: PlanEvent, workout: Workout | None, items: list[ExerciseItem],
             actuals: dict[UUID, ActualEntry]) -> Record:
    event = None
    if row.deleted_at is None and workout is not None:
        present = [item for item in items if item.deleted_at is None]
        event = Event(
            date=row.scheduled_date, status=row.status, createdAt=row.created_at.replace(tzinfo=UTC),
            completedAt=row.completed_at.replace(tzinfo=UTC) if row.completed_at else None,
            startedAt=row.started_at.replace(tzinfo=UTC) if row.started_at else None,
            actualDurationSec=row.actual_duration_sec,
            energyActuals=row.energy_actuals,
            energyCalibration=row.energy_calibration,
            workout=WorkoutPayload(
                id=workout.client_key or workout.id.hex, name=workout.name,
                startTime=workout.start_time.strftime("%H:%M"), durationMin=workout.duration_min,
                items=[item_snapshot(item) for item in present],
            ),
            actuals={
                (item.client_key or item.id.hex): Actual(
                    sets=record.sets, reps=record.reps, seconds=record.seconds,
                    weightKg=float(record.weight_kg) if record.weight_kg is not None else None,
                )
                for item in present if (record := actuals.get(item.id)) is not None
            },
        )
    return Record(key=row.sync_key, cloudId=row.id, version=row.sync_version, event=event)


def changes(db: Session, owner: UUID, cursor: int, limit: int) -> Page:
    rows = list(db.scalars(
        select(PlanEvent)
        .where(PlanEvent.owner_user_id == owner, PlanEvent.sync_sequence > cursor)
        .options(selectinload(PlanEvent.workout).selectinload(Workout.items).selectinload(ExerciseItem.actual))
        .order_by(PlanEvent.sync_sequence).limit(limit + 1)
    ))
    result = []
    for row in rows[:limit]:
        workout = row.workout
        items = workout.items if workout else []
        result.append(snapshot(row, workout, items, {item.id: item.actual for item in items if item.actual}))
    return Page(records=result, cursor=rows[len(result) - 1].sync_sequence if result else cursor,
                hasMore=len(rows) > limit)


def lock_workout(db: Session, row: PlanEvent):
    workout = db.scalar(select(Workout).where(
        Workout.owner_user_id == row.owner_user_id, Workout.plan_event_id == row.id,
    ).with_for_update())
    if workout is None:
        return None, [], {}
    items = list(db.scalars(select(ExerciseItem).where(
        ExerciseItem.owner_user_id == row.owner_user_id, ExerciseItem.workout_id == workout.id,
    ).order_by(ExerciseItem.position).with_for_update()))
    actuals = db.scalars(select(ActualEntry).where(
        ActualEntry.owner_user_id == row.owner_user_id, ActualEntry.workout_id == workout.id,
    ).with_for_update())
    return workout, items, {actual.exercise_item_id: actual for actual in actuals}


def store_event(db: Session, row: PlanEvent, event: Event, workout: Workout | None,
                items: list[ExerciseItem], actuals: dict[UUID, ActualEntry]) -> Record:
    row.scheduled_date = event.date
    row.status = event.status
    row.created_at = event.createdAt.astimezone(UTC).replace(tzinfo=None)
    row.completed_at = event.completedAt.astimezone(UTC).replace(tzinfo=None) if event.completedAt else None
    if event.startedAt is not None and row.started_at is None:
        row.started_at = event.startedAt.astimezone(UTC).replace(tzinfo=None)
    row.actual_duration_sec = event.actualDurationSec
    if event.status not in ("done", "partial"):
        row.energy_actuals = None
        row.energy_calibration = None
    elif event.energyActuals is not None:
        row.energy_actuals = [part.model_dump(mode="json", exclude_none=True) for part in event.energyActuals]
    if event.status in ("done", "partial") and event.energyCalibration is not None:
        row.energy_calibration = event.energyCalibration.model_dump(mode="json")
    row.deleted_at = None
    db.flush()

    if workout is None:
        workout = Workout(owner_user_id=row.owner_user_id, plan_event_id=row.id)
        db.add(workout)
    workout.client_key = event.workout.id
    workout.name = event.workout.name
    workout.duration_min = event.workout.durationMin
    workout.start_time = time.fromisoformat(event.workout.startTime)
    workout.deleted_at = None
    db.flush()

    original = {item.client_key or item.id.hex: item for item in items}
    incoming = {item.id for item in event.workout.items}
    # Move occupied positions before applying the new order. Keep removed actions for history.
    free = max([len(incoming), *(item.position for item in items)]) + 1
    for item in items:
        if item.deleted_at is None:
            item.position = free
            free += 1
            if (item.client_key or item.id.hex) not in incoming:
                item.deleted_at = utc_now()
    db.flush()

    active = []
    for position, value in enumerate(event.workout.items):
        item = original.get(value.id)
        if item is None:
            item = ExerciseItem(owner_user_id=row.owner_user_id, workout_id=workout.id, client_key=value.id)
            db.add(item)
        item.position = position
        item.deleted_at = None
        item.action = value.action
        item.mode = value.mode
        item.sets = value.sets
        item.reps = value.reps
        item.target_sec = value.targetSec
        item.rest_sec = value.restSec
        item.weight_kg = value.weightKg
        item.note = value.note
        active.append(item)
    db.flush()

    for item in active:
        value = (event.actuals or {}).get(item.client_key or item.id.hex)
        actual = actuals.get(item.id)
        if value is None:
            if actual is not None:
                db.delete(actual)
                actuals.pop(item.id)
            continue
        if actual is None:
            actual = ActualEntry(owner_user_id=row.owner_user_id, plan_event_id=row.id,
                                 workout_id=workout.id, exercise_item_id=item.id)
            db.add(actual)
            actuals[item.id] = actual
        actual.sets, actual.reps = value.sets, value.reps
        actual.weight_kg, actual.seconds = value.weightKg, value.seconds
    return snapshot(row, workout, active, actuals)


def mutate(db: Session, principal: Principal, payload: Mutation, *, commit: bool = True) -> MutationResult:
    user = lock_principal(db, principal)
    canonical = payload.model_dump(mode="json")
    # A queued operation from before the new optional field keeps the same receipt fingerprint.
    if canonical["event"] is not None and canonical["event"]["energyCalibration"] is None:
        canonical["event"].pop("energyCalibration")
    if canonical["event"] is not None and canonical["event"]["energyActuals"] is None:
        canonical["event"].pop("energyActuals")
    if canonical["event"] is not None and canonical["event"]["startedAt"] is None:
        canonical["event"].pop("startedAt")
    document = json.dumps(canonical, sort_keys=True, separators=(",", ":"))
    digest = sha256(document.encode()).digest()
    receipt = db.get(SyncReceipt, (user.id, payload.mutationId), with_for_update=True)
    if receipt is not None:
        if receipt.fingerprint != digest:
            raise HTTPException(409, {"code": "idempotency_key_reused", "message": "此操作编号已使用，请刷新后重试"})
        return MutationResult.model_validate(receipt.result)

    row = db.scalar(select(PlanEvent).where(
        PlanEvent.owner_user_id == user.id, PlanEvent.sync_key == payload.key,
    ).with_for_update())
    if commit and row and row.goal_task_id and row.status != "done":
        status = db.scalar(select(Goal.status).join(Phase, Phase.goal_id==Goal.id)
                           .join(Task, Task.phase_id==Phase.id).where(Task.id==row.goal_task_id))
        if status == "paused":
            raise HTTPException(409, "该训练目标已暂停，请先恢复目标")
    if row is None and payload.event is None and payload.expectedVersion == 0:
        result = MutationResult(outcome="applied", record=None)
    elif (row.sync_version if row else 0) != payload.expectedVersion:
        existing = snapshot(row, *lock_workout(db, row)) if row else None
        return MutationResult(outcome="conflict", record=existing)
    else:
        user.sync_cursor += 1
        if row is None:
            row = PlanEvent(owner_user_id=user.id, sync_key=payload.key, sync_version=1,
                            sync_sequence=user.sync_cursor)
            db.add(row)
        else:
            row.sync_version += 1
            row.sync_sequence = user.sync_cursor
        if payload.event is None:
            row.deleted_at = utc_now()
            record = snapshot(row, None, [], {})
        else:
            record = store_event(db, row, payload.event, *lock_workout(db, row)) if row.id else store_event(
                db, row, payload.event, None, [], {},
            )
        result = MutationResult(outcome="applied", record=record)

    db.add(SyncReceipt(owner_user_id=user.id, mutation_id=payload.mutationId,
                       fingerprint=digest, result=result.model_dump(mode="json")))
    if commit:
        db.commit()
    else:
        db.flush()
    return result
