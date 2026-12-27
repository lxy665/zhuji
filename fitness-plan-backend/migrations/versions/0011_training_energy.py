"""Keep the actual movements used for training energy estimates."""
from alembic import op
import sqlalchemy as sa

revision = "0011_training_energy"
down_revision = "0010_training_goals"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("plan_events", sa.Column("energy_actuals", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("plan_events", "energy_actuals")
