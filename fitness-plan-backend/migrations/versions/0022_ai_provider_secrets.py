"""Persist encrypted managed AI provider credentials."""
from alembic import op
from sqlalchemy import Column, String
from sqlalchemy.dialects.mysql import DATETIME

revision = "0022_ai_provider_secrets"
down_revision = "0021_operations"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "ai_provider_secrets",
        Column("provider", String(32), primary_key=True),
        Column("ciphertext", String(768), nullable=False),
        Column("updated_at", DATETIME(fsp=6), nullable=False),
    )


def downgrade():
    op.drop_table("ai_provider_secrets")
