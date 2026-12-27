"""Track structured operational outcomes with date and status indexes."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME

revision = "0021_operations"
down_revision = "0020_single_app_session"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "operation_events",
        sa.Column("request_id", sa.String(32), primary_key=True),
        sa.Column("created_at", DATETIME(fsp=6), nullable=False),
        sa.Column("area", sa.String(16), nullable=False),
        sa.Column("step", sa.String(32), nullable=False),
        sa.Column("outcome", sa.String(24), nullable=False),
        sa.Column("http_status", sa.Integer, nullable=False),
        sa.Column("duration_ms", sa.Integer, nullable=False),
        sa.Column("app_version", sa.String(24)),
        sa.Column("owner_id", sa.Uuid, sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("resource_id", sa.Uuid),
        sa.Column("detail_code", sa.String(40)),
        sa.Column("solver_status", sa.String(24)),
        sa.Column("solver_ms", sa.Integer),
        sa.Column("task_band", sa.String(12)),
    )
    op.create_index("ix_operation_time", "operation_events", ["created_at", "request_id"])
    op.create_index("ix_operation_filter", "operation_events", ["area", "outcome", "created_at"])


def downgrade():
    op.drop_table("operation_events")
