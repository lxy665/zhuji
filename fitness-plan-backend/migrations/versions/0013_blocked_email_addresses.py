"""Retain the address while an email is blocked."""

from alembic import op
import sqlalchemy as sa

revision = "0013_blocked_email_addresses"
down_revision = "0012_energy_catalog"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("email_policies", sa.Column("blocked_email", sa.String(254), nullable=True))


def downgrade() -> None:
    op.drop_column("email_policies", "blocked_email")
