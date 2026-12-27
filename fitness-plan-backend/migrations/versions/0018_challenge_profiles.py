"""Add public profile and generate new challenge codes while preserving old links."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import MEDIUMTEXT
from app.services.challenge_codes import new_code

revision = "0018_challenge_profiles"
down_revision = "0017_challenges_and_calibration"
branch_labels = None
depends_on = None

def upgrade():
    op.add_column("users", sa.Column("nickname", sa.String(24)))
    op.add_column("users", sa.Column("avatar_data", MEDIUMTEXT()))
    op.add_column("challenges", sa.Column("legacy_code", sa.String(32, collation="utf8mb4_bin")))
    op.create_unique_constraint("uq_challenges_legacy_code", "challenges", ["legacy_code"])
    db = op.get_bind()
    old_rows = db.execute(sa.text("SELECT id, invite_code FROM challenges WHERE CHAR_LENGTH(invite_code) <> 6")).all()
    taken = set(db.scalars(sa.text("SELECT invite_code FROM challenges")))
    for row in old_rows:
        code = new_code()
        while code in taken:
            code = new_code()
        taken.add(code)
        db.execute(sa.text("UPDATE challenges SET invite_code=:code, legacy_code=:old WHERE id=:id"),
                   {"id":row.id,"old":row.invite_code,"code":code})

def downgrade():
    op.drop_constraint("uq_challenges_legacy_code", "challenges", type_="unique")
    op.drop_column("challenges", "legacy_code")
    op.drop_column("users", "avatar_data")
    op.drop_column("users", "nickname")
