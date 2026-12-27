from datetime import date, datetime, time
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

Key = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.:-]{1,160}$")]
Label = Annotated[str, StringConstraints(min_length=1, max_length=255)]
Positive = Annotated[int, Field(ge=1, le=2_000_000_000)]
NonNegative = Annotated[int, Field(ge=0, le=2_000_000_000)]
Weight = Annotated[float, Field(ge=0, le=999_999_999, allow_inf_nan=False)]


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Item(Payload):
    id: Key
    action: Label
    mode: Literal["reps", "time"]
    sets: Positive
    reps: Positive | None = None
    targetSec: Positive
    restSec: NonNegative
    weightKg: Weight | None = None
    note: Annotated[str, Field(max_length=4000)] | None = None


class WorkoutPayload(Payload):
    id: Key
    name: Label
    startTime: Annotated[str, StringConstraints(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")]
    durationMin: Positive
    items: Annotated[list[Item], Field(max_length=200)]


class Actual(Payload):
    sets: Positive
    reps: NonNegative | None = None
    weightKg: Weight | None = None
    seconds: NonNegative | None = None


class EnergyActual(Actual):
    action: Label
    mode: Literal["reps", "time"]
    targetSec: Positive
    plannedReps: Positive | None = None


class EnergyCalibration(Payload):
    version: Literal[1]
    input: Annotated[str, Field(max_length=65000)]
    kcal: Annotated[float, Field(ge=0, le=1000000, allow_inf_nan=False)]


class Event(Payload):
    energyCalibration: EnergyCalibration | None = None
    energyActuals: Annotated[list[EnergyActual], Field(max_length=200)] | None = None
    date: date
    workout: WorkoutPayload
    status: Literal["pending", "done", "partial", "skipped"]
    completedAt: AwareDatetime | None = None
    startedAt: AwareDatetime | None = None
    actuals: Annotated[dict[Key, Actual], Field(max_length=200)] | None = None
    actualDurationSec: NonNegative | None = None
    createdAt: AwareDatetime

    @model_validator(mode="after")
    def valid_items(self):
        ids = {item.id for item in self.workout.items}
        if len(ids) != len(self.workout.items) or not ids.issuperset(self.actuals or {}):
            raise ValueError("动作标识必须唯一，且与实际训练记录对应")
        return self


class Mutation(Payload):
    mutationId: Key
    key: Key
    expectedVersion: Annotated[int, Field(ge=0, le=2_000_000_000)]
    event: Event | None


class Record(BaseModel):
    key: str
    cloudId: UUID
    version: int
    event: Event | None


class MutationResult(BaseModel):
    outcome: Literal["applied", "conflict"]
    record: Record | None


class Page(BaseModel):
    records: list[Record]
    cursor: int
    hasMore: bool
