"""Core MySQL tables for accounts, training records and plan history."""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    CheckConstraint,
    Date,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.mysql import BINARY, DATETIME, MEDIUMTEXT, TIME
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class Id:
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)


class Owned:
    owner_user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False
    )


class Timestamps:
    created_at: Mapped[datetime] = mapped_column(
        DATETIME(fsp=6), server_default=text("(UTC_TIMESTAMP(6))")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DATETIME(fsp=6),
        server_default=text("(UTC_TIMESTAMP(6))"),
        onupdate=text("UTC_TIMESTAMP(6)"),
    )


def owned_reference(name: str, column: str, target: str) -> ForeignKeyConstraint:
    return ForeignKeyConstraint(
        ("owner_user_id", column), (f"{target}.owner_user_id", f"{target}.id"), name=name
    )


class User(Id, Timestamps, Base):
    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("email", name="uq_users_email"),
        CheckConstraint("role COLLATE utf8mb4_bin IN ('user', 'admin')", name="ck_users_role"),
    )

    email: Mapped[str] = mapped_column(String(254))
    archived_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))

    password_hash: Mapped[str | None] = mapped_column(String(255))
    nickname: Mapped[str | None] = mapped_column(String(24))
    avatar_data: Mapped[str | None] = mapped_column(MEDIUMTEXT)
    role: Mapped[str] = mapped_column(String(12), server_default="user")
    disabled_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))

    sync_cursor: Mapped[int] = mapped_column(BigInteger, server_default="0")

    profile: Mapped[UserProfile | None] = relationship(viewonly=True)

    @property
    def status(self) -> str:
        if self.archived_at is not None:
            return "archived"
        if self.disabled_at is not None:
            return "disabled"
        return "active"


class AIProviderSecret(Base):
    __tablename__ = "ai_provider_secrets"

    provider: Mapped[str] = mapped_column(String(32), primary_key=True)
    ciphertext: Mapped[str] = mapped_column(String(768), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6), nullable=False)


class RegistrationCode(Base):
    __tablename__ = "registration_codes"

    email_key: Mapped[bytes] = mapped_column(BINARY(32), primary_key=True)
    code_digest: Mapped[bytes] = mapped_column(BINARY(32))
    sent_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))
    attempts: Mapped[int] = mapped_column(Integer)
    consumed_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))


class UserProfile(Timestamps, Base):
    __tablename__ = "user_profiles"
    __table_args__ = (
        CheckConstraint(
            "weight_kg > 0 AND height_cm > 0 AND age > 0",
            name="ck_user_profiles_body_metrics",
        ),
        CheckConstraint("gender COLLATE utf8mb4_bin IN ('male', 'female', 'other')", name="ck_user_profiles_gender"),
    )

    owner_user_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"), primary_key=True)
    weight_kg: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    height_cm: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    age: Mapped[int | None]
    gender: Mapped[str | None] = mapped_column(String(12))


class PlanEvent(Id, Owned, Timestamps, Base):
    __tablename__ = "plan_events"
    __table_args__ = (
        UniqueConstraint("owner_user_id", "id", name="uq_plan_events_owner_id"),
        UniqueConstraint("owner_user_id", "sync_key", name="uq_plan_events_sync_key"),
        UniqueConstraint("owner_user_id", "sync_sequence", name="uq_plan_events_sync_sequence"),
        Index("ix_plan_events_owner_date", "owner_user_id", "scheduled_date"),
        Index("ix_plan_events_deleted_date_id", "deleted_at", "scheduled_date", "id"),
        Index("ix_plan_events_owner_goal_task", "owner_user_id", "goal_task_id"),
        owned_reference("fk_plan_events_goal_task_owner", "goal_task_id", "tasks"),
        CheckConstraint(
            "status COLLATE utf8mb4_bin IN ('pending', 'done', 'partial', 'skipped')", name="ck_plan_events_status"
        ),
        CheckConstraint("actual_duration_sec >= 0", name="ck_plan_events_actual_duration"),
    )

    scheduled_date: Mapped[date] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(12), server_default="pending")
    completed_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))
    started_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))
    plan_revision_id: Mapped[UUID | None] = mapped_column(Uuid)
    actual_duration_sec: Mapped[int | None]
    deleted_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))

    energy_actuals: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON)
    energy_calibration: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    goal_task_id: Mapped[UUID | None] = mapped_column(Uuid)
    sync_key: Mapped[str] = mapped_column(String(160, collation="utf8mb4_bin"))
    sync_version: Mapped[int] = mapped_column(Integer, server_default="1")
    sync_sequence: Mapped[int] = mapped_column(BigInteger)

    workout: Mapped[Workout | None] = relationship(viewonly=True)


class Workout(Id, Owned, Timestamps, Base):
    __tablename__ = "workouts"
    __table_args__ = (
        owned_reference("fk_workouts_event_owner", "plan_event_id", "plan_events"),
        UniqueConstraint("owner_user_id", "id", name="uq_workouts_owner_id"),
        UniqueConstraint("owner_user_id", "plan_event_id", name="uq_workouts_event"),
        UniqueConstraint(
            "owner_user_id", "plan_event_id", "id", name="uq_workouts_event_snapshot"
        ),
        CheckConstraint("duration_min > 0", name="ck_workouts_duration"),
        CheckConstraint(
            "start_time BETWEEN '00:00:00' AND '23:59:59'", name="ck_workouts_start_time"
        ),
    )

    # NULL identifies a reusable template; an event carries an independent copy.
    plan_event_id: Mapped[UUID | None] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(255))
    start_time: Mapped[time] = mapped_column(TIME)
    duration_min: Mapped[int]
    deleted_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))

    client_key: Mapped[str | None] = mapped_column(String(160, collation="utf8mb4_bin"))

    items: Mapped[list[ExerciseItem]] = relationship(
        order_by="ExerciseItem.position", viewonly=True
    )


class ExerciseItem(Id, Owned, Timestamps, Base):
    __tablename__ = "exercise_items"
    __table_args__ = (
        owned_reference("fk_exercise_items_workout_owner", "workout_id", "workouts"),
        UniqueConstraint(
            "owner_user_id", "workout_id", "id", name="uq_exercise_items_workout_id"
        ),
        UniqueConstraint(
            "owner_user_id", "workout_id", "position", name="uq_exercise_items_position"
        ),
        CheckConstraint("mode COLLATE utf8mb4_bin IN ('reps', 'time')", name="ck_exercise_items_mode"),
        CheckConstraint(
            "position >= 0 AND sets > 0 AND target_sec > 0 AND rest_sec >= 0 "
            "AND reps > 0 AND weight_kg >= 0",
            name="ck_exercise_items_values",
        ),
    )

    workout_id: Mapped[UUID] = mapped_column(Uuid)
    position: Mapped[int]
    action: Mapped[str] = mapped_column(String(255))
    mode: Mapped[str] = mapped_column(String(8))
    sets: Mapped[int]
    reps: Mapped[int | None]
    target_sec: Mapped[int]
    rest_sec: Mapped[int]
    weight_kg: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    note: Mapped[str | None] = mapped_column(Text)
    deleted_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))

    client_key: Mapped[str | None] = mapped_column(String(160, collation="utf8mb4_bin"))

    actual: Mapped[ActualEntry | None] = relationship(viewonly=True)


class ActualEntry(Owned, Timestamps, Base):
    __tablename__ = "actual_entries"
    __table_args__ = (
        ForeignKeyConstraint(
            ("owner_user_id", "plan_event_id", "workout_id"),
            ("workouts.owner_user_id", "workouts.plan_event_id", "workouts.id"),
            name="fk_actual_entries_event_workout",
        ),
        ForeignKeyConstraint(
            ("owner_user_id", "workout_id", "exercise_item_id"),
            ("exercise_items.owner_user_id", "exercise_items.workout_id", "exercise_items.id"),
            name="fk_actual_entries_exercise_item",
        ),
        Index("ix_actual_entries_event_workout", "owner_user_id", "plan_event_id", "workout_id"),
        Index("ix_actual_entries_exercise_item", "owner_user_id", "workout_id", "exercise_item_id"),
        CheckConstraint(
            "sets > 0 AND reps >= 0 AND weight_kg >= 0 AND seconds >= 0",
            name="ck_actual_entries_values",
        ),
    )

    exercise_item_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    plan_event_id: Mapped[UUID] = mapped_column(Uuid)
    workout_id: Mapped[UUID] = mapped_column(Uuid)
    sets: Mapped[int]
    reps: Mapped[int | None]
    weight_kg: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    seconds: Mapped[int | None]


class Goal(Id, Owned, Timestamps, Base):
    __tablename__ = "goals"
    __table_args__ = (UniqueConstraint("owner_user_id", "id", name="uq_goals_owner_id"),)

    title: Mapped[str] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(Text)
    start_date: Mapped[date | None] = mapped_column(Date)
    end_date: Mapped[date | None] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(12), server_default="active")
    archived_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))

    source_copy_id: Mapped[UUID | None] = mapped_column(Uuid, ForeignKey("plan_copies.id", ondelete="SET NULL"))

    constraints: Mapped[list[GoalConstraint]] = relationship(viewonly=True)
    phases: Mapped[list[Phase]] = relationship(order_by="Phase.position", viewonly=True)
    revisions: Mapped[list[PlanRevision]] = relationship(
        order_by="PlanRevision.version", viewonly=True
    )


class GoalConstraint(Id, Owned, Timestamps, Base):
    __tablename__ = "goal_constraints"
    __table_args__ = (
        owned_reference("fk_goal_constraints_goal_owner", "goal_id", "goals"),
        Index("ix_goal_constraints_owner_goal", "owner_user_id", "goal_id"),
        CheckConstraint("JSON_TYPE(settings) = 'OBJECT'", name="ck_goal_constraints_settings"),
    )

    goal_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(64))
    settings: Mapped[dict[str, Any]] = mapped_column(JSON)


class Phase(Id, Owned, Timestamps, Base):
    __tablename__ = "phases"
    __table_args__ = (
        owned_reference("fk_phases_goal_owner", "goal_id", "goals"),
        UniqueConstraint("owner_user_id", "id", name="uq_phases_owner_id"),
        UniqueConstraint("owner_user_id", "goal_id", "position", name="uq_phases_position"),
        CheckConstraint("position >= 0", name="ck_phases_position"),
    )

    goal_id: Mapped[UUID] = mapped_column(Uuid)
    title: Mapped[str] = mapped_column(String(255))
    position: Mapped[int]

    tasks: Mapped[list[Task]] = relationship(order_by="Task.position", viewonly=True)


class Task(Id, Owned, Timestamps, Base):
    __tablename__ = "tasks"
    __table_args__ = (
        owned_reference("fk_tasks_phase_owner", "phase_id", "phases"),
        UniqueConstraint("owner_user_id", "id", name="uq_tasks_owner_id"),
        UniqueConstraint("owner_user_id", "phase_id", "position", name="uq_tasks_position"),
        CheckConstraint("position >= 0 AND duration_min > 0", name="ck_tasks_values"),
    )

    phase_id: Mapped[UUID] = mapped_column(Uuid)
    title: Mapped[str] = mapped_column(String(255))
    position: Mapped[int]
    duration_min: Mapped[int | None]
    priority: Mapped[str] = mapped_column(String(10), server_default="medium")
    prerequisites: Mapped[list[str] | None] = mapped_column(JSON)
    completion_criteria: Mapped[str] = mapped_column(String(500), server_default="")


class PlanRevision(Id, Owned, Timestamps, Base):
    __tablename__ = "plan_revisions"
    __table_args__ = (
        owned_reference("fk_plan_revisions_goal_owner", "goal_id", "goals"),
        UniqueConstraint("owner_user_id", "id", name="uq_plan_revisions_owner_id"),
        UniqueConstraint("owner_user_id", "goal_id", "version", name="uq_plan_revisions_version"),
        CheckConstraint("version > 0 AND schema_version > 0", name="ck_plan_revisions_versions"),
        CheckConstraint("JSON_TYPE(operations) = 'ARRAY'", name="ck_plan_revisions_operations"),
    )

    goal_id: Mapped[UUID] = mapped_column(Uuid)
    version: Mapped[int]
    schema_version: Mapped[int] = mapped_column(Integer, server_default="1")
    operations: Mapped[list[dict[str, Any]]] = mapped_column(JSON)

    snapshot: Mapped[PlanSnapshot | None] = relationship(viewonly=True)


class TrainingFeedback(Id, Owned, Timestamps, Base):
    __tablename__ = "training_feedback"
    __table_args__ = (
        owned_reference("fk_training_feedback_goal_owner", "goal_id", "goals"),
        Index("ix_training_feedback_goal", "owner_user_id", "goal_id"),
    )

    goal_id: Mapped[UUID] = mapped_column(Uuid)
    kind: Mapped[str] = mapped_column(String(20))
    details: Mapped[dict[str, Any]] = mapped_column(JSON)


class PlanSnapshot(Owned, Timestamps, Base):
    __tablename__ = "plan_snapshots"
    __table_args__ = (
        owned_reference("fk_plan_snapshots_revision_owner", "plan_revision_id", "plan_revisions"),
        Index("ix_plan_snapshots_owner_revision", "owner_user_id", "plan_revision_id"),
        CheckConstraint("JSON_TYPE(payload) = 'OBJECT'", name="ck_plan_snapshots_payload"),
    )

    plan_revision_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)


class AuthSession(Id, Owned, Timestamps, Base):
    __tablename__ = "auth_sessions"
    __table_args__ = (
        UniqueConstraint("refresh_digest", name="uq_auth_sessions_refresh_digest"),
        Index("ix_auth_sessions_owner_revoked", "owner_user_id", "revoked_at"),
    )

    refresh_digest: Mapped[bytes] = mapped_column(BINARY(32))
    expires_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))
    revoked_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))
    revoke_reason: Mapped[str | None] = mapped_column(String(24))


class AuthThrottle(Base):
    __tablename__ = "auth_throttles"

    key: Mapped[bytes] = mapped_column(BINARY(32), primary_key=True)
    window_started_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))
    attempts: Mapped[int]


class AuthAudit(Id, Base):
    __tablename__ = "auth_audit_events"
    __table_args__ = (
        Index("ix_auth_audit_events_user_created", "user_id", "created_at"),
    )

    user_id: Mapped[UUID | None] = mapped_column(Uuid, ForeignKey("users.id"))
    event: Mapped[str] = mapped_column(String(40))
    request_id: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(
        DATETIME(fsp=6), server_default=text("(UTC_TIMESTAMP(6))")
    )


class SyncReceipt(Base):
    __tablename__ = "sync_receipts"

    owner_user_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"), primary_key=True)
    mutation_id: Mapped[str] = mapped_column(String(160, collation="utf8mb4_bin"), primary_key=True)
    fingerprint: Mapped[bytes] = mapped_column(BINARY(32))
    result: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(
        DATETIME(fsp=6), server_default=text("(UTC_TIMESTAMP(6))")
    )



class EnergyCoefficient(Base):
    __tablename__ = "energy_coefficients"
    code: Mapped[str] = mapped_column(String(5), primary_key=True)
    met: Mapped[Decimal] = mapped_column(Numeric(4, 1))
    label: Mapped[str] = mapped_column(String(120))
    formula: Mapped[str] = mapped_column(String(24))


class EnergyAlias(Base):
    __tablename__ = "energy_aliases"
    name: Mapped[str] = mapped_column(String(32, collation="utf8mb4_bin"), primary_key=True)
    code: Mapped[str | None] = mapped_column(String(5), ForeignKey("energy_coefficients.code"))
    checked_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))

# MySQL installations may use different defaults. Domain tables share one engine and charset.
for table in Base.metadata.tables.values():
    table.dialect_options["mysql"].update(
        engine="InnoDB", charset="utf8mb4", collate="utf8mb4_0900_ai_ci"
    )


class WorkspaceSection(Base):
    __tablename__ = "workspace_sections"

    owner_user_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"), primary_key=True)
    kind: Mapped[str] = mapped_column(String(24), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer)
    payload: Mapped[Any] = mapped_column(JSON)


class AppPresence(Base):
    __tablename__ = "app_presence"
    __table_args__ = (Index("ix_app_presence_seen", "seen_at"),)

    connection_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    owner_user_id: Mapped[UUID | None] = mapped_column(Uuid, ForeignKey("users.id"))
    seen_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))


class ProductEvent(Base):
    __tablename__ = "product_events"
    __table_args__ = (
        Index("ix_product_events_date", "created_at"),
        Index("ix_product_events_owner_date", "owner_user_id", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    owner_user_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"))
    name: Mapped[str] = mapped_column(String(48))
    app_version: Mapped[str] = mapped_column(String(24))
    subject: Mapped[str | None] = mapped_column(String(100))
    category: Mapped[str | None] = mapped_column(String(40))
    model: Mapped[str | None] = mapped_column(String(64))
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))


class AdminInvitation(Id, Timestamps, Base):
    __tablename__ = "admin_invitations"

    email: Mapped[str] = mapped_column(String(254), unique=True)
    token_digest: Mapped[bytes] = mapped_column(BINARY(32), unique=True)
    inviter_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"))
    expires_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))
    used_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))


class AdminFactor(Base):
    __tablename__ = "admin_factors"

    user_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"), primary_key=True)
    secret: Mapped[str] = mapped_column(String(255))
    enabled: Mapped[bool]
    last_step: Mapped[int | None] = mapped_column(BigInteger)


class DirectoryView(Id, Timestamps, Base):
    __tablename__ = "directory_views"

    owner_user_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"))
    name: Mapped[str] = mapped_column(String(80))
    filters: Mapped[Any] = mapped_column(JSON)
    shared: Mapped[bool]


class AppFeedback(Id, Timestamps, Base):
    __tablename__ = "app_feedback"

    owner_user_id: Mapped[UUID] = mapped_column(Uuid, ForeignKey("users.id"))
    app_version: Mapped[str] = mapped_column(String(24))
    category: Mapped[str] = mapped_column(String(24))
    body: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16))


class ApiHour(Base):
    __tablename__ = "api_hours"

    bucket: Mapped[datetime] = mapped_column(DATETIME(fsp=6), primary_key=True)
    requests: Mapped[int] = mapped_column(BigInteger)
    errors: Mapped[int] = mapped_column(BigInteger)
    duration_ms: Mapped[int] = mapped_column(BigInteger)


class EmailPolicy(Base):
    __tablename__ = "email_policies"

    email_digest: Mapped[bytes] = mapped_column(BINARY(32), primary_key=True)
    blocked_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))
    blocked_email: Mapped[str | None] = mapped_column(String(254))

class PlanShare(Id, Owned, Base):
    __tablename__ = "plan_shares"
    __table_args__ = (
        owned_reference("fk_plan_shares_goal_owner", "goal_id", "goals"),
        Index("ix_plan_shares_owner_goal", "owner_user_id", "goal_id"),
    )

    goal_id: Mapped[UUID] = mapped_column(Uuid)
    token_hash: Mapped[bytes] = mapped_column(BINARY(32), unique=True)
    permission: Mapped[str] = mapped_column(String(12))
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))
    expires_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))
    revoked_at: Mapped[datetime | None] = mapped_column(DATETIME(fsp=6))


class PlanCopy(Id, Owned, Base):
    __tablename__ = "plan_copies"
    __table_args__ = (UniqueConstraint("owner_user_id", "source_kind", "source_key", "operation_id", name="uq_plan_copy_request"),)

    source_kind: Mapped[str] = mapped_column(String(12))
    source_key: Mapped[UUID] = mapped_column(Uuid)
    operation_id: Mapped[UUID | None] = mapped_column(Uuid)
    goal_id: Mapped[UUID | None] = mapped_column(Uuid, ForeignKey("goals.id", ondelete="SET NULL"))
    fingerprint: Mapped[bytes] = mapped_column(BINARY(32))
    result: Mapped[dict[str, Any]] = mapped_column(JSON)


class OperationEvent(Base):
    __tablename__ = "operation_events"
    __table_args__ = (
        Index("ix_operation_time", "created_at", "request_id"),
        Index("ix_operation_filter", "area", "outcome", "created_at"),
    )

    request_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DATETIME(fsp=6))
    area: Mapped[str] = mapped_column(String(16))
    step: Mapped[str] = mapped_column(String(32))
    outcome: Mapped[str] = mapped_column(String(24))
    http_status: Mapped[int]
    duration_ms: Mapped[int]
    app_version: Mapped[str | None] = mapped_column(String(24))
    owner_id: Mapped[UUID | None] = mapped_column(Uuid, ForeignKey("users.id", ondelete="SET NULL"))
    resource_id: Mapped[UUID | None] = mapped_column(Uuid)
    detail_code: Mapped[str | None] = mapped_column(String(40))
    solver_status: Mapped[str | None] = mapped_column(String(24))
    solver_ms: Mapped[int | None]
    task_band: Mapped[str | None] = mapped_column(String(12))
