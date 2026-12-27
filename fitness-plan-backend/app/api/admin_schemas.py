from datetime import date, datetime
from typing import Generic, Literal, TypeVar
from uuid import UUID

from pydantic import BaseModel

T = TypeVar("T")
AccountStatus = Literal["active", "disabled", "archived"]
TrainingStatus = Literal["pending", "done", "partial", "skipped"]


class Page(BaseModel, Generic[T]):
    items: list[T]
    page: int
    page_size: int
    total: int


class AccountRow(BaseModel):
    id: UUID
    email: str
    role: Literal["user", "admin"]
    status: AccountStatus
    created_at: datetime


class AccountDetail(AccountRow):
    updated_at: datetime
    training_count: int


class TrainingRow(BaseModel):
    id: UUID
    owner_id: UUID
    owner_email: str
    date: date
    title: str
    status: TrainingStatus
    actual_duration_sec: int | None


class MovementActual(BaseModel):
    sets: int
    reps: int | None
    weight_kg: float | None
    seconds: int | None


class Movement(BaseModel):
    action: str
    mode: Literal["reps", "time"]
    sets: int
    reps: int | None
    target_sec: int
    rest_sec: int
    weight_kg: float | None
    actual: MovementActual | None


class TrainingDetail(TrainingRow):
    start_time: str | None
    duration_min: int | None
    completed_at: datetime | None
    movements: list[Movement]
