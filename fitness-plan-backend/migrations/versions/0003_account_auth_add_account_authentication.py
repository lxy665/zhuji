"""Add account credentials, revocable sessions, throttling and audit events."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import mysql

revision = "0003_account_auth"
down_revision = "0002_core_schema"
branch_labels = None
depends_on = None

TABLE_OPTIONS = {
    "mysql_charset": "utf8mb4",
    "mysql_collate": "utf8mb4_0900_ai_ci",
    "mysql_engine": "InnoDB",
}


def upgrade() -> None:
    op.add_column("users", sa.Column("password_hash", sa.String(255), nullable=True))
    op.add_column("users", sa.Column("role", sa.String(12), server_default="user", nullable=False))
    op.add_column("users", sa.Column("disabled_at", mysql.DATETIME(fsp=6), nullable=True))
    op.create_check_constraint(
        "ck_users_role", "users", "role COLLATE utf8mb4_bin IN ('user', 'admin')"
    )

    op.create_table(
        "auth_sessions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("refresh_digest", mysql.BINARY(32), nullable=False),
        sa.Column("expires_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("revoked_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), server_default=sa.text("(UTC_TIMESTAMP(6))"), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), server_default=sa.text("(UTC_TIMESTAMP(6))"), nullable=False),
        sa.UniqueConstraint("refresh_digest", name="uq_auth_sessions_refresh_digest"),
        **TABLE_OPTIONS,
    )
    op.create_index("ix_auth_sessions_owner_revoked", "auth_sessions", ["owner_user_id", "revoked_at"])
    op.create_table(
        "auth_throttles",
        sa.Column("key", mysql.BINARY(32), primary_key=True),
        sa.Column("window_started_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        **TABLE_OPTIONS,
    )
    op.create_table(
        "auth_audit_events",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("event", sa.String(40), nullable=False),
        sa.Column("request_id", sa.String(32), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), server_default=sa.text("(UTC_TIMESTAMP(6))"), nullable=False),
        **TABLE_OPTIONS,
    )
    op.create_index("ix_auth_audit_events_user_created", "auth_audit_events", ["user_id", "created_at"])


def downgrade() -> None:
    op.drop_table("auth_audit_events")
    op.drop_table("auth_throttles")
    op.drop_table("auth_sessions")
    op.drop_constraint("ck_users_role", "users", type_="check")
    op.drop_column("users", "disabled_at")
    op.drop_column("users", "role")
    op.drop_column("users", "password_hash")
