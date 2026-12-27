"""Store training feedback and protect sessions that have started."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME

revision = "0014_training_replanning"
down_revision = "0013_blocked_email_addresses"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("plan_events", sa.Column("started_at", DATETIME(fsp=6)))
    op.add_column("plan_events", sa.Column("plan_revision_id", sa.Uuid()))
    op.create_table(
        "training_feedback",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column("goal_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("details", sa.JSON(), nullable=False),
        sa.Column("created_at", DATETIME(fsp=6), nullable=False, server_default=sa.text("CURRENT_TIMESTAMP(6)")),
        sa.Column("updated_at", DATETIME(fsp=6), nullable=False, server_default=sa.text("CURRENT_TIMESTAMP(6)")),
        sa.ForeignKeyConstraint(["owner_user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["owner_user_id", "goal_id"], ["goals.owner_user_id", "goals.id"],
                                name="fk_training_feedback_goal_owner", ondelete="CASCADE"),
    )
    op.create_index("ix_training_feedback_goal", "training_feedback", ["owner_user_id", "goal_id"])


def downgrade():
    op.drop_table("training_feedback")
    op.drop_column("plan_events", "plan_revision_id")
    op.drop_column("plan_events", "started_at")
