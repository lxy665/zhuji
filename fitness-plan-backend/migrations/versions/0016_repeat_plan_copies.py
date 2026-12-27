"""Key plan copies by explicit confirmation while retaining legacy receipts."""
from alembic import op
import sqlalchemy as sa

revision = "0016_repeat_plan_copies"
down_revision = "0015_plan_sharing"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("plan_copies", sa.Column("operation_id", sa.Uuid()))
    op.create_unique_constraint("uq_plan_copy_request", "plan_copies",
                                ["owner_user_id", "source_kind", "source_key", "operation_id"])
    op.drop_constraint("uq_plan_copies_source", "plan_copies", type_="unique")


def downgrade():
    op.create_unique_constraint("uq_plan_copies_source", "plan_copies",
                                ["owner_user_id", "source_kind", "source_key"])
    op.drop_constraint("uq_plan_copy_request", "plan_copies", type_="unique")
    op.drop_column("plan_copies", "operation_id")
