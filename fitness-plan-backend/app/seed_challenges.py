"""Create annual public examples using only the previously seeded synthetic accounts."""
from calendar import monthrange
from datetime import datetime, timedelta
from uuid import uuid5, NAMESPACE_URL

from sqlalchemy import func, insert, select
from sqlalchemy.orm import Session

from app.api.challenges import add_member
from app.challenge_tables import challenges
from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import utc_now
from app.models import PlanEvent, User
from app.seed_samples import SAMPLE_NAMES, sample_id
from app.services.challenge_codes import new_code
from app.services.insights import LOCAL_OFFSET, local_date

NICKNAMES = [
    "夜跑偷月亮", "铁片泡乌龙", "山岚举重", "卷毛补给站", "咕噜深蹲派", "哑铃养鲸人",
    "三分醒七分练", "拉伸月球人", "海盐杠铃", "落日练肩员", "一组接一组", "半糖训练册",
    "风把护腕吹走", "翻山的小麒麟", "小熊领队", "晨钟偏爱卧推",
    "深蹲不认路", "杠铃下看银河", "早八练腿人", "蛋白粉兑晚霞", "海风数到十",
    "轮到我推了", "三角肌有点忙", "雨伞陪我练", "行星拉力器", "山顶补给队",
    "胡桃练核心", "下班拎铁回家",
]
ANNUAL = [
    ("全年 52 练", "sessions", 52),
    ("百练打卡", "sessions", 100),
    ("每周两练 · 104 场", "sessions", 104),
    ("力量积累 · 60 吨", "volume", 60_000),
    ("全年举起 120 吨", "volume", 120_000),
]
INVITED = [
    ("下班后的训练搭子", "sessions", 72),
    ("周末自由重量组", "volume", 45_000),
    ("小团体全年百场", "sessions", 100),
]


def seed(db):
    seeded = {sample_id(handle): handle for handle in SAMPLE_NAMES}
    available = [u for u in db.scalars(select(User).where(
        User.id.in_(seeded), User.role == "user", User.archived_at.is_(None), User.disabled_at.is_(None))
        ) if u.email == seeded[u.id] + "@members.zhuji.example"]
    if len(available) < 8:
        raise RuntimeError("数据库没有足够的原有演示账号")
    today = local_date(utc_now())
    start = today - timedelta(days=45)
    qualified = dict(db.execute(select(PlanEvent.owner_user_id, func.count()).where(
        PlanEvent.owner_user_id.in_([u.id for u in available]), PlanEvent.status == "done",
        PlanEvent.deleted_at.is_(None), PlanEvent.scheduled_date >= start)
        .group_by(PlanEvent.owner_user_id)).tuples().all())
    available.sort(key=lambda user: (-qualified.get(user.id, 0), user.email))
    profiles = 0
    for user, name in zip(available, NICKNAMES):
        if user.nickname is None:
            user.nickname = name
            profiles += 1
    existing_codes = set(db.scalars(select(challenges.c.invite_code)))
    created = added = 0
    examples = [(*row, "public") for row in ANNUAL] + [(*row, "invite") for row in INVITED]
    for i, (name, metric, target, visibility) in enumerate(examples):
        challenge_id = uuid5(NAMESPACE_URL, "https://members.zhuji.example/challenge/" + name)
        if db.scalar(select(challenges.c.id).where(challenges.c.id == challenge_id)):
            continue
        first = start + timedelta(days=(i * 5) % 29)
        year = first.year + 1
        anniversary = first.replace(year=year, day=min(first.day, monthrange(year, first.month)[1]))
        end = anniversary - timedelta(days=1)
        joined_on = datetime.combine(first, datetime.min.time()) - LOCAL_OFFSET
        count = (7 + i) if visibility == "public" else (3 + i % 3)
        chosen = [available[(i * 3 + slot) % len(available)] for slot in range(min(count, len(available)))]
        code = new_code()
        while code in existing_codes:
            code = new_code()
        existing_codes.add(code)
        db.execute(insert(challenges).values(id=challenge_id, creator_id=chosen[0].id, name=name,
            start_date=first, end_date=end, visibility=visibility, target_metric=metric, target=target,
            invite_code=code, rule_version=1))
        for member in chosen:
            member.avatar_data = None
            add_member(db, challenge_id, member.id, max(joined_on, member.created_at))
            added += 1
        created += 1
    db.commit()
    return created, added, profiles


if __name__ == "__main__":
    with Session(build_engine(Settings())) as session:
        created, added, profiles = seed(session)
        print(f"Challenges: {created}; memberships: {added}; nicknames: {profiles}")
