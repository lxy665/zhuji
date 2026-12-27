"""Add core training schema

Revision ID: 0002_core_schema
Revises: 0001_backend_baseline
Create Date: 2026-12-04 19:42:49.771481
"""
from typing import Sequence

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import mysql
from sqlalchemy.sql.schema import SchemaItem

revision: str = '0002_core_schema'
down_revision: str | Sequence[str] | None = '0001_backend_baseline'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def create_table(name: str, *items: SchemaItem) -> None:
    op.create_table(
        name,
        *items,
        mysql_charset="utf8mb4",
        mysql_collate="utf8mb4_0900_ai_ci",
        mysql_engine="InnoDB",
    )


def upgrade() -> None:
    create_table(
        'users',
        sa.Column('email', sa.String(length=254), nullable=False),
        sa.Column('archived_at', mysql.DATETIME(fsp=6), nullable=True),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('email', name='uq_users_email'),
    )
    create_table(
        'goals',
        sa.Column('title', sa.String(length=255), nullable=False),
        sa.Column('description', sa.Text(), nullable=True),
        sa.Column('archived_at', mysql.DATETIME(fsp=6), nullable=True),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner_user_id', 'id', name='uq_goals_owner_id'),
    )
    create_table(
        'plan_events',
        sa.Column('scheduled_date', sa.Date(), nullable=False),
        sa.Column('status', sa.String(length=12), server_default='pending', nullable=False),
        sa.Column('completed_at', mysql.DATETIME(fsp=6), nullable=True),
        sa.Column('actual_duration_sec', sa.Integer(), nullable=True),
        sa.Column('deleted_at', mysql.DATETIME(fsp=6), nullable=True),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint("status COLLATE utf8mb4_bin IN ('pending', 'done', 'partial', 'skipped')", name='ck_plan_events_status'),
        sa.CheckConstraint('actual_duration_sec >= 0', name='ck_plan_events_actual_duration'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner_user_id', 'id', name='uq_plan_events_owner_id'),
    )
    op.create_index('ix_plan_events_owner_date', 'plan_events', ['owner_user_id', 'scheduled_date'], unique=False)
    create_table(
        'user_profiles',
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('weight_kg', sa.Numeric(precision=12, scale=3), nullable=True),
        sa.Column('height_cm', sa.Numeric(precision=12, scale=3), nullable=True),
        sa.Column('age', sa.Integer(), nullable=True),
        sa.Column('gender', sa.String(length=12), nullable=True),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint("gender COLLATE utf8mb4_bin IN ('male', 'female', 'other')", name='ck_user_profiles_gender'),
        sa.CheckConstraint('weight_kg > 0 AND height_cm > 0 AND age > 0', name='ck_user_profiles_body_metrics'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('owner_user_id'),
    )
    create_table(
        'goal_constraints',
        sa.Column('goal_id', sa.Uuid(), nullable=False),
        sa.Column('kind', sa.String(length=64), nullable=False),
        sa.Column('settings', sa.JSON(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint("JSON_TYPE(settings) = 'OBJECT'", name='ck_goal_constraints_settings'),
        sa.ForeignKeyConstraint(['owner_user_id', 'goal_id'], ['goals.owner_user_id', 'goals.id'], name='fk_goal_constraints_goal_owner'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_goal_constraints_owner_goal', 'goal_constraints', ['owner_user_id', 'goal_id'], unique=False)
    create_table(
        'phases',
        sa.Column('goal_id', sa.Uuid(), nullable=False),
        sa.Column('title', sa.String(length=255), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint('position >= 0', name='ck_phases_position'),
        sa.ForeignKeyConstraint(['owner_user_id', 'goal_id'], ['goals.owner_user_id', 'goals.id'], name='fk_phases_goal_owner'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner_user_id', 'goal_id', 'position', name='uq_phases_position'),
        sa.UniqueConstraint('owner_user_id', 'id', name='uq_phases_owner_id'),
    )
    create_table(
        'plan_revisions',
        sa.Column('goal_id', sa.Uuid(), nullable=False),
        sa.Column('version', sa.Integer(), nullable=False),
        sa.Column('schema_version', sa.Integer(), server_default='1', nullable=False),
        sa.Column('operations', sa.JSON(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint("JSON_TYPE(operations) = 'ARRAY'", name='ck_plan_revisions_operations'),
        sa.CheckConstraint('version > 0 AND schema_version > 0', name='ck_plan_revisions_versions'),
        sa.ForeignKeyConstraint(['owner_user_id', 'goal_id'], ['goals.owner_user_id', 'goals.id'], name='fk_plan_revisions_goal_owner'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner_user_id', 'goal_id', 'version', name='uq_plan_revisions_version'),
        sa.UniqueConstraint('owner_user_id', 'id', name='uq_plan_revisions_owner_id'),
    )
    create_table(
        'workouts',
        sa.Column('plan_event_id', sa.Uuid(), nullable=True),
        sa.Column('name', sa.String(length=255), nullable=False),
        sa.Column('start_time', mysql.TIME(), nullable=False),
        sa.Column('duration_min', sa.Integer(), nullable=False),
        sa.Column('deleted_at', mysql.DATETIME(fsp=6), nullable=True),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint('duration_min > 0', name='ck_workouts_duration'),
        sa.CheckConstraint(
            "start_time BETWEEN '00:00:00' AND '23:59:59'", name="ck_workouts_start_time"
        ),
        sa.ForeignKeyConstraint(['owner_user_id', 'plan_event_id'], ['plan_events.owner_user_id', 'plan_events.id'], name='fk_workouts_event_owner'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner_user_id', 'id', name='uq_workouts_owner_id'),
        sa.UniqueConstraint('owner_user_id', 'plan_event_id', 'id', name='uq_workouts_event_snapshot'),
        sa.UniqueConstraint('owner_user_id', 'plan_event_id', name='uq_workouts_event'),
    )
    create_table(
        'exercise_items',
        sa.Column('workout_id', sa.Uuid(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('action', sa.String(length=255), nullable=False),
        sa.Column('mode', sa.String(length=8), nullable=False),
        sa.Column('sets', sa.Integer(), nullable=False),
        sa.Column('reps', sa.Integer(), nullable=True),
        sa.Column('target_sec', sa.Integer(), nullable=False),
        sa.Column('rest_sec', sa.Integer(), nullable=False),
        sa.Column('weight_kg', sa.Numeric(precision=12, scale=3), nullable=True),
        sa.Column('note', sa.Text(), nullable=True),
        sa.Column('deleted_at', mysql.DATETIME(fsp=6), nullable=True),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint("mode COLLATE utf8mb4_bin IN ('reps', 'time')", name='ck_exercise_items_mode'),
        sa.CheckConstraint('position >= 0 AND sets > 0 AND target_sec > 0 AND rest_sec >= 0 AND reps > 0 AND weight_kg >= 0', name='ck_exercise_items_values'),
        sa.ForeignKeyConstraint(['owner_user_id', 'workout_id'], ['workouts.owner_user_id', 'workouts.id'], name='fk_exercise_items_workout_owner'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner_user_id', 'workout_id', 'id', name='uq_exercise_items_workout_id'),
        sa.UniqueConstraint('owner_user_id', 'workout_id', 'position', name='uq_exercise_items_position'),
    )
    create_table(
        'plan_snapshots',
        sa.Column('plan_revision_id', sa.Uuid(), nullable=False),
        sa.Column('payload', sa.JSON(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint("JSON_TYPE(payload) = 'OBJECT'", name='ck_plan_snapshots_payload'),
        sa.ForeignKeyConstraint(['owner_user_id', 'plan_revision_id'], ['plan_revisions.owner_user_id', 'plan_revisions.id'], name='fk_plan_snapshots_revision_owner'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('plan_revision_id'),
    )
    op.create_index('ix_plan_snapshots_owner_revision', 'plan_snapshots', ['owner_user_id', 'plan_revision_id'], unique=False)
    create_table(
        'tasks',
        sa.Column('phase_id', sa.Uuid(), nullable=False),
        sa.Column('title', sa.String(length=255), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('duration_min', sa.Integer(), nullable=True),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint('position >= 0 AND duration_min > 0', name='ck_tasks_values'),
        sa.ForeignKeyConstraint(['owner_user_id', 'phase_id'], ['phases.owner_user_id', 'phases.id'], name='fk_tasks_phase_owner'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('owner_user_id', 'phase_id', 'position', name='uq_tasks_position'),
    )
    create_table(
        'actual_entries',
        sa.Column('exercise_item_id', sa.Uuid(), nullable=False),
        sa.Column('plan_event_id', sa.Uuid(), nullable=False),
        sa.Column('workout_id', sa.Uuid(), nullable=False),
        sa.Column('sets', sa.Integer(), nullable=False),
        sa.Column('reps', sa.Integer(), nullable=True),
        sa.Column('weight_kg', sa.Numeric(precision=12, scale=3), nullable=True),
        sa.Column('seconds', sa.Integer(), nullable=True),
        sa.Column('owner_user_id', sa.Uuid(), nullable=False),
        sa.Column('created_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.Column('updated_at', mysql.DATETIME(fsp=6), server_default=sa.text('(UTC_TIMESTAMP(6))'), nullable=False),
        sa.CheckConstraint('sets > 0 AND reps >= 0 AND weight_kg >= 0 AND seconds >= 0', name='ck_actual_entries_values'),
        sa.ForeignKeyConstraint(['owner_user_id', 'plan_event_id', 'workout_id'], ['workouts.owner_user_id', 'workouts.plan_event_id', 'workouts.id'], name='fk_actual_entries_event_workout'),
        sa.ForeignKeyConstraint(['owner_user_id', 'workout_id', 'exercise_item_id'], ['exercise_items.owner_user_id', 'exercise_items.workout_id', 'exercise_items.id'], name='fk_actual_entries_exercise_item'),
        sa.ForeignKeyConstraint(['owner_user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('exercise_item_id'),
    )
    op.create_index('ix_actual_entries_event_workout', 'actual_entries', ['owner_user_id', 'plan_event_id', 'workout_id'], unique=False)
    op.create_index('ix_actual_entries_exercise_item', 'actual_entries', ['owner_user_id', 'workout_id', 'exercise_item_id'], unique=False)


def downgrade() -> None:
    op.drop_table('actual_entries')
    op.drop_table('tasks')
    op.drop_table('plan_snapshots')
    op.drop_table('exercise_items')
    op.drop_table('workouts')
    op.drop_table('plan_revisions')
    op.drop_table('phases')
    op.drop_table('goal_constraints')
    op.drop_table('user_profiles')
    op.drop_table('plan_events')
    op.drop_table('goals')
    op.drop_table('users')
