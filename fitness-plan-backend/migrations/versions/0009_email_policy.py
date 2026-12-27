"""Serialize account lifecycle changes and remember blocked addresses."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import BINARY, DATETIME

revision = "0009_email_policy"
down_revision = "0008_operator_settings"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "email_policies",
        sa.Column("email_digest", BINARY(32), primary_key=True),
        sa.Column("blocked_at", DATETIME(fsp=6)),
    )


def downgrade() -> None:
    op.drop_table("email_policies")
