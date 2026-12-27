"""Add synchronized account data, foreground presence and product events."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import DATETIME

revision = "0007_product_data"
down_revision = "0006_registration_codes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workspace_sections",
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("kind", sa.String(24), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    op.create_table(
        "app_presence",
        sa.Column("connection_id", sa.Uuid(), primary_key=True),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("seen_at", DATETIME(fsp=6), nullable=False),
    )
    op.create_index("ix_app_presence_seen", "app_presence", ["seen_at"])
    op.create_table(
        "product_events",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("name", sa.String(48), nullable=False),
        sa.Column("app_version", sa.String(24), nullable=False),
        sa.Column("subject", sa.String(100)),
        sa.Column("category", sa.String(40)),
        sa.Column("model", sa.String(64)),
        sa.Column("duration_ms", sa.Integer()),
        sa.Column("created_at", DATETIME(fsp=6), nullable=False),
    )
    op.create_index("ix_product_events_date", "product_events", ["created_at"])
    op.create_index("ix_product_events_owner_date", "product_events", ["owner_user_id", "created_at"])


def downgrade() -> None:
    op.drop_table("product_events")
    op.drop_table("app_presence")
    op.drop_table("workspace_sections")
