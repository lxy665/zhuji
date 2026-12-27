"""Retain the latest active session for each App account."""
from alembic import op
import sqlalchemy as sa

revision = "0020_single_app_session"
down_revision = "0019_challenge_created_at"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("auth_sessions", sa.Column("revoke_reason", sa.String(24), nullable=True))
    op.execute("""
        UPDATE auth_sessions session
        JOIN (
            SELECT id, ROW_NUMBER() OVER (
                PARTITION BY owner_user_id ORDER BY created_at DESC, id DESC
            ) AS position
            FROM auth_sessions
            WHERE revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(6)
        ) ranked ON ranked.id = session.id
        JOIN users account ON account.id = session.owner_user_id
        SET session.revoked_at = UTC_TIMESTAMP(6), session.revoke_reason = 'session_replaced'
        WHERE account.role = 'user' AND ranked.position > 1
    """)


def downgrade():
    op.drop_column("auth_sessions", "revoke_reason")
