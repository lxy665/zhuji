"""Extend the local showcase with private challenges tied to existing synthetic workouts."""
from collections import Counter
from datetime import datetime, timedelta
from decimal import Decimal
from random import Random
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import insert, select, update
from sqlalchemy.orm import Session

from app.api.challenges import add_member, earned_training
from app.challenge_tables import challenges, members
from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import utc_now
from app.models import User
from app.seed_samples import SAMPLE_NAMES, sample_id
from app.services.challenge_codes import new_code
from app.services.insights import LOCAL_OFFSET, local_date


NAMES = (
    "晚风训练局", "周六杠铃小队", "晨间唤醒计划", "宿舍力量社", "午间充电站",
    "深蹲从今天开始", "硬拉搭档集训", "跑后力量补给", "新手卧推进阶", "三站循环力量",
    "每周到馆约定", "铁馆好友圈", "下班来一组", "有限器械全身练", "腿日同行",
    "推拉平衡训练", "开春稳定出勤", "力量底座重建", "同事健身搭子", "三大项进度册",
    "八点训练小组", "哑铃进阶营", "冬季在家练", "杠铃慢慢加", "暑前训练约定",
    "上肢专项组", "老友返馆计划", "周末双人训练", "固定时段练力量", "训练量稳步加码",
)


def fixture_id(name):
    return uuid5(NAMESPACE_URL, "https://members.zhuji.example/challenge/" + name)


def sample_target(db, challenge, active, position):
    amount_by_user = Counter()
    metric = challenge["target_metric"]
    for user, volume in earned_training(db, challenge, active).values():
        amount_by_user[user] += 1 if metric == "sessions" else volume
    totals = sorted((value for value in amount_by_user.values() if value > 0), reverse=True)
    if position % 4 == 0 or not totals:
        return max(18, (totals[0] if totals else 0) + 12) if metric == "sessions" else max(
            Decimal(10_000), (totals[0] if totals else 0) + 5_000)
    reference = totals[min(position % 3, len(totals) - 1)]
    if metric == "sessions":
        return max(1, int(reference))
    return max(Decimal(100), reference // 100 * 100)


def seed(db):
    handles = {sample_id(handle): handle for handle in SAMPLE_NAMES}
    eligible = [user for user in db.scalars(select(User).where(
        User.id.in_(handles), User.role == "user", User.archived_at.is_(None), User.disabled_at.is_(None)
    )) if user.email == f"{handles[user.id]}@members.zhuji.example"]
    if len(eligible) < 9:
        raise RuntimeError("原有演示账号不足")
    eligible.sort(key=lambda user: user.email)
    known = {user.id for user in eligible}
    codes = set(db.scalars(select(challenges.c.invite_code)))
    today = local_date(utc_now())
    random = Random(24817)
    created = enrolled = 0
    for i, name in enumerate(NAMES):
        cid = fixture_id(name)
        chosen = random.sample(eligible, 3 + i % 7)
        if db.scalar(select(challenges.c.id).where(challenges.c.id == cid)):
            continue
        first = today - timedelta(days=9 + i * 2)
        joined = datetime.combine(first, datetime.min.time()) - LOCAL_OFFSET
        row = dict(id=cid, creator_id=chosen[0].id, name=name, start_date=first,
                   end_date=first + timedelta(days=364), visibility="invite",
                   target_metric="volume" if i % 2 else "sessions", rule_version=1,
                   created_at=max(joined - timedelta(hours=2), chosen[0].created_at))
        active = [{"user_id": user.id, "periods": [[max(user.created_at, joined).isoformat(), None]]}
                  for user in chosen]
        code = new_code()
        while code in codes:
            code = new_code()
        codes.add(code)
        db.execute(insert(challenges).values(**row, target=sample_target(db, row, active, i), invite_code=code))
        for member in chosen:
            add_member(db, cid, member.id, max(joined, member.created_at))
            enrolled += 1
        created += 1

    if created:
        for position, name in enumerate(("下班后的训练搭子", "周末自由重量组"), start=1):
            cid = fixture_id(name)
            row = db.execute(select(challenges).where(challenges.c.id == cid,
                             challenges.c.visibility == "invite")).mappings().one_or_none()
            active = db.execute(select(members).where(members.c.challenge_id == cid)).mappings().all()
            if row and row["creator_id"] in known and active and all(m["user_id"] in known for m in active):
                db.execute(update(challenges).where(challenges.c.id == cid).values(
                    target=sample_target(db, row, [m for m in active if m["left_at"] is None], position)))
    return created, enrolled


if __name__ == "__main__":
    with Session(build_engine(Settings())) as session, session.begin():
        created, enrolled = seed(session)
        print(f"Private challenges added: {created}; memberships added: {enrolled}")
