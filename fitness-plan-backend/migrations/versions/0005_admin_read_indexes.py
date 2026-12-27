"""Index visible training dates for the global read-only directory."""
from alembic import op

revision = "0005_admin_read_indexes"
down_revision = "0004_training_sync"
branch_labels = None
depends_on = None

INDEX_NAME = "ix_plan_events_deleted_date_id"


def upgrade() -> None:
    op.create_index(INDEX_NAME, "plan_events", ["deleted_at", "scheduled_date", "id"])


def downgrade() -> None:
    op.drop_index(INDEX_NAME, table_name="plan_events")
