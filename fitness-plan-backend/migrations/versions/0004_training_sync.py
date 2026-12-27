"""Version training records and store per-account mutation receipts."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import mysql

revision = "0004_training_sync"
down_revision = "0003_account_auth"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("sync_cursor", sa.BigInteger(), server_default="0", nullable=False))
    op.add_column("plan_events", sa.Column("sync_key", sa.String(160, collation="utf8mb4_bin"), nullable=True))
    op.add_column("plan_events", sa.Column("sync_version", sa.Integer(), server_default="1", nullable=False))
    op.add_column("plan_events", sa.Column("sync_sequence", sa.BigInteger(), nullable=True))
    op.execute("""
        UPDATE plan_events AS event
        JOIN (
            SELECT id, ROW_NUMBER() OVER (PARTITION BY owner_user_id ORDER BY created_at, id) AS seq
            FROM plan_events
        ) AS ranked ON event.id = ranked.id
        SET event.sync_key = event.id, event.sync_sequence = ranked.seq
    """)
    op.execute("""
        UPDATE users JOIN (
            SELECT owner_user_id, MAX(sync_sequence) AS seq FROM plan_events GROUP BY owner_user_id
        ) AS training ON users.id = training.owner_user_id
        SET users.sync_cursor = training.seq
    """)
    op.alter_column("plan_events", "sync_key", existing_type=sa.String(160, collation="utf8mb4_bin"), nullable=False)
    op.alter_column("plan_events", "sync_sequence", existing_type=sa.BigInteger(), nullable=False)
    op.create_unique_constraint("uq_plan_events_sync_key", "plan_events", ["owner_user_id", "sync_key"])
    op.create_unique_constraint("uq_plan_events_sync_sequence", "plan_events", ["owner_user_id", "sync_sequence"])
    for table in ("workouts", "exercise_items"):
        op.add_column(table, sa.Column("client_key", sa.String(160, collation="utf8mb4_bin"), nullable=True))

    op.create_table(
        "sync_receipts",
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("mutation_id", sa.String(160, collation="utf8mb4_bin"), primary_key=True),
        sa.Column("fingerprint", mysql.BINARY(32), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), server_default=sa.text("(UTC_TIMESTAMP(6))"), nullable=False),
        mysql_charset="utf8mb4", mysql_collate="utf8mb4_0900_ai_ci", mysql_engine="InnoDB",
    )


def downgrade() -> None:
    op.drop_table("sync_receipts")
    for table in ("workouts", "exercise_items"):
        op.drop_column(table, "client_key")
    op.drop_constraint("uq_plan_events_sync_sequence", "plan_events", type_="unique")
    op.drop_constraint("uq_plan_events_sync_key", "plan_events", type_="unique")
    for column in ("sync_sequence", "sync_version", "sync_key"):
        op.drop_column("plan_events", column)
    op.drop_column("users", "sync_cursor")
