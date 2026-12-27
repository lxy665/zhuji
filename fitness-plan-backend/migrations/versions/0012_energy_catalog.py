"""Share vetted exercise coefficients and movement aliases."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME

revision = "0012_energy_catalog"
down_revision = "0011_training_energy"
branch_labels = None
depends_on = None
CATALOG = [
    ("02024", 2.8, "轻强度核心训练", ["平板支撑","卷腹","crunch","plank"]),
    ("02048", 5, "中等强度椭圆机", ["椭圆机","elliptical"]),
    ("02052", 5, "负重深蹲或硬拉", ["硬拉","罗马尼亚硬拉","负重深蹲","杠铃深蹲","deadlift"]),
    ("02054", 3.5, "一般综合抗阻训练", ["卧推","哑铃卧推","杠铃卧推","哑铃弯举","bench press"]),
    ("02056", 3, "一般自重阻力训练", ["俯卧撑","引体向上","push-up","pull-up"]),
    ("02058", 9.8, "壶铃摆动", ["壶铃摆动","kettlebell swing"]),
    ("02064", 3.8, "一般居家训练", []),
    ("02068", 11, "一般跳绳", ["跳绳","jump rope"]),
    ("02071", 5, "中等强度划船机", ["划船机","rowing machine"]),
    ("02101", 2.3, "轻度拉伸", ["拉伸","stretch"]),
    ("02105", 2.8, "一般普拉提", ["普拉提","pilates"]),
    ("01200", 6.8, "一般固定单车", ["固定单车","动感单车","健身车"]),
    ("01016", 7, "中等速度骑行", ["骑行","自行车","cycling"]),
    ("12020", 7.5, "自选速度慢跑", ["慢跑","跑步","jogging"]),
    ("17190", 3.8, "中速步行", ["散步","步行","walking"]),
    ("17200", 4.8, "快走", ["快走","brisk walking"]),
]


def upgrade() -> None:
    coefficient = op.create_table(
        "energy_coefficients",
        sa.Column("code", sa.String(5), primary_key=True),
        sa.Column("met", sa.Numeric(4, 1), nullable=False),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("formula", sa.String(24), nullable=False),
        mysql_charset="utf8mb4",
    )
    aliases = op.create_table(
        "energy_aliases",
        sa.Column("name", sa.String(32, collation="utf8mb4_bin"), primary_key=True),
        sa.Column("code", sa.String(5), sa.ForeignKey("energy_coefficients.code")),
        sa.Column("checked_at", DATETIME(fsp=6)),
        mysql_charset="utf8mb4",
    )
    op.bulk_insert(coefficient, [
        {"code": code, "met": met, "label": label, "formula": "active_met_v1"} for code, met, label, _ in CATALOG
    ])
    op.bulk_insert(aliases, [
        {"name": name, "code": code, "checked_at": None} for code, _, _, names in CATALOG for name in names
    ])


def downgrade() -> None:
    op.drop_table("energy_aliases")
    op.drop_table("energy_coefficients")
