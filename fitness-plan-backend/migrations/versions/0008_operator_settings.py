"""Add administrator invitation, MFA, saved views and App feedback."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import BINARY, DATETIME

revision = "0008_operator_settings"
down_revision = "0007_product_data"
branch_labels = None
depends_on = None


def identity():
    return sa.Column("id", sa.Uuid(), primary_key=True)


def stamps():
    now = sa.text("(UTC_TIMESTAMP(6))")
    return [sa.Column(name, DATETIME(fsp=6), server_default=now, nullable=False)
            for name in ("created_at", "updated_at")]


def upgrade() -> None:
    op.create_table(
        "api_hours", sa.Column("bucket", DATETIME(fsp=6), primary_key=True),
        sa.Column("requests", sa.BigInteger(), nullable=False),
        sa.Column("errors", sa.BigInteger(), nullable=False),
        sa.Column("duration_ms", sa.BigInteger(), nullable=False),
    )
    op.create_table(
        "admin_invitations", identity(), *stamps(),
        sa.Column("email", sa.String(254), unique=True, nullable=False),
        sa.Column("token_digest", BINARY(32), unique=True, nullable=False),
        sa.Column("inviter_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("expires_at", DATETIME(fsp=6), nullable=False),
        sa.Column("used_at", DATETIME(fsp=6)),
    )
    op.create_table(
        "admin_factors", sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("secret", sa.String(255), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("last_step", sa.BigInteger()),
    )
    op.create_table(
        "directory_views", identity(), *stamps(),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("filters", sa.JSON(), nullable=False),
        sa.Column("shared", sa.Boolean(), nullable=False),
    )
    op.create_table(
        "app_feedback", identity(), *stamps(),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("app_version", sa.String(24), nullable=False),
        sa.Column("category", sa.String(24), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
    )


def downgrade() -> None:
    for table in ("app_feedback", "directory_views", "admin_factors", "admin_invitations", "api_hours"):
        op.drop_table(table)
