"""Share immutable, sanitized workout plans and keep independent copy receipts."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import BINARY, DATETIME

revision = "0015_plan_sharing"
down_revision = "0014_training_replanning"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "plan_shares",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("goal_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", BINARY(32), nullable=False, unique=True),
        sa.Column("permission", sa.String(12), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("created_at", DATETIME(fsp=6), nullable=False),
        sa.Column("expires_at", DATETIME(fsp=6), nullable=False),
        sa.Column("revoked_at", DATETIME(fsp=6)),
        sa.ForeignKeyConstraint(["owner_user_id", "goal_id"], ["goals.owner_user_id", "goals.id"],
                                name="fk_plan_shares_goal_owner", ondelete="CASCADE"),
    )
    op.create_index("ix_plan_shares_owner_goal", "plan_shares", ["owner_user_id", "goal_id"])
    op.create_table(
        "plan_copies",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_kind", sa.String(12), nullable=False),
        sa.Column("source_key", sa.Uuid(), nullable=False),
        sa.Column("goal_id", sa.Uuid(), sa.ForeignKey("goals.id", ondelete="SET NULL")),
        sa.Column("fingerprint", BINARY(32), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
        sa.UniqueConstraint("owner_user_id", "source_kind", "source_key", name="uq_plan_copies_source"),
    )
    op.add_column("goals", sa.Column("source_copy_id", sa.Uuid()))
    op.create_foreign_key("fk_goals_source_copy", "goals", "plan_copies", ["source_copy_id"], ["id"], ondelete="SET NULL")


def downgrade():
    op.drop_constraint("fk_goals_source_copy", "goals", type_="foreignkey")
    op.drop_column("goals", "source_copy_id")
    op.drop_table("plan_copies")
    op.drop_table("plan_shares")
