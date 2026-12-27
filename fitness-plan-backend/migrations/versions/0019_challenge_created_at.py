"""Store challenge creation time."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME

revision = "0019_challenge_created_at"
down_revision = "0018_challenge_profiles"
branch_labels = None
depends_on = None

def upgrade():
    op.add_column("challenges", sa.Column("created_at", DATETIME(fsp=6)))
    op.execute("""UPDATE challenges c LEFT JOIN challenge_members m
      ON c.id = m.challenge_id AND c.creator_id = m.user_id
    SET c.created_at = COALESCE(
      STR_TO_DATE(JSON_UNQUOTE(JSON_EXTRACT(m.periods, '$[0][0]')), '%Y-%m-%dT%H:%i:%s.%f'),
      CAST(c.start_date AS DATETIME))""")
    op.alter_column("challenges", "created_at", existing_type=DATETIME(fsp=6),
                    nullable=False, server_default=sa.text("(UTC_TIMESTAMP(6))"))
    op.create_index("ix_challenge_created", "challenges", ["created_at"])

def downgrade():
    op.drop_index("ix_challenge_created", table_name="challenges")
    op.drop_column("challenges", "created_at")
