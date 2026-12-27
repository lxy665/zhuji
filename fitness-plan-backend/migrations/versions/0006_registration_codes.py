"""Store one-time email registration challenges."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import BINARY, DATETIME

revision = "0006_registration_codes"
down_revision = "0005_admin_read_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "registration_codes",
        sa.Column("email_key", BINARY(32), primary_key=True),
        sa.Column("code_digest", BINARY(32), nullable=False),
        sa.Column("sent_at", DATETIME(fsp=6), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("consumed_at", DATETIME(fsp=6), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("registration_codes")
