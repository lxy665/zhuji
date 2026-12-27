"""Add manual goal fields and connect training events to goal tasks."""
from alembic import op
import sqlalchemy as sa

revision = "0010_training_goals"
down_revision = "0009_email_policy"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("goals", sa.Column("start_date", sa.Date(), nullable=True))
    op.add_column("goals", sa.Column("end_date", sa.Date(), nullable=True))
    op.add_column("goals", sa.Column("status", sa.String(12), server_default="active", nullable=False))
    op.add_column("tasks", sa.Column("priority", sa.String(10), server_default="medium", nullable=False))
    op.add_column("tasks", sa.Column("prerequisites", sa.JSON(), nullable=True))
    op.add_column("tasks", sa.Column("completion_criteria", sa.String(500), server_default="", nullable=False))
    op.create_unique_constraint("uq_tasks_owner_id", "tasks", ["owner_user_id", "id"])
    op.add_column("plan_events", sa.Column("goal_task_id", sa.Uuid(), nullable=True))
    op.create_index("ix_plan_events_owner_goal_task", "plan_events", ["owner_user_id", "goal_task_id"])
    op.create_foreign_key("fk_plan_events_goal_task_owner", "plan_events", "tasks",
                          ["owner_user_id", "goal_task_id"], ["owner_user_id", "id"])


def downgrade() -> None:
    op.drop_constraint("fk_plan_events_goal_task_owner", "plan_events", type_="foreignkey")
    op.drop_index("ix_plan_events_owner_goal_task", table_name="plan_events")
    op.drop_column("plan_events", "goal_task_id")
    op.drop_constraint("uq_tasks_owner_id", "tasks", type_="unique")
    for column in ("completion_criteria", "prerequisites", "priority"):
        op.drop_column("tasks", column)
    for column in ("status", "end_date", "start_date"):
        op.drop_column("goals", column)
