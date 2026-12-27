"""Load realistic synthetic product activity into a local development database."""

from datetime import UTC, datetime, time, timedelta
from random import Random
from uuid import uuid5, NAMESPACE_URL

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.sync_schemas import Actual, Event, Item, WorkoutPayload
from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import utc_now
from app.models import AuthAudit, PlanEvent, ProductEvent, User
from app.services.insights import LOCAL_OFFSET, local_date
from app.services.sync import store_event

SAMPLE_NAMES = """
lin.qinghe jiang.yunxi he.chengyu song.zichen xu.zhiruo liang.yu
gu.yifan lu.xin chen.muyang fang.yiran zhou.han wu.yuning
xie.wenbo tong.yile qin.ruochuan qiu.yue zeng.changning sun.moran
yuan.shen mo.yuting bai.haoyu yang.zhiqiu zhao.mingyuan tang.ke
shen.yutong deng.jiayi ye.song mao.ruilin ji.xuran peng.yao
zhu.wanqing tan.cheng zhuo.yining ma.zixiao luo.jun wen.tianyu
yan.zhihan cao.yifei zheng.yiran cai.jiaqi ni.shuyu han.qi
le.yulin xiaonan.qi xiong.ran wang.chen su.jun wei.yannan
""".split()
TRAININGS = [
    ("胸背力量", [("杠铃卧推", 1), ("坐姿划船", 1), ("平板支撑", 0)]),
    ("下肢力量", [("杠铃深蹲", 1), ("罗马尼亚硬拉", 1), ("站姿提踵", 1)]),
    ("上肢综合", [("哑铃肩推", 1), ("高位下拉", 1), ("哑铃弯举", 1)]),
    ("核心与灵活性", [("死虫", 1), ("平板支撑", 0), ("髋部拉伸", 0)]),
    ("全身循环", [("俯卧撑", 1), ("哑铃深蹲", 1), ("哑铃侧平举", 1)]),
]
VERSIONS = ["2.4.4", "2.5.0", "2.5.1", "2.6.0"]


def sample_id(label: str):
    return uuid5(NAMESPACE_URL, "https://members.zhuji.example/" + label)


def at(day, hour=18):
    return (datetime.combine(day, time(hour)) - LOCAL_OFFSET).replace(tzinfo=UTC)


def seed(db: Session) -> tuple[int, int]:
    today = local_date(utc_now())
    random = Random(81245)
    added = sessions = 0
    for index, handle in enumerate(SAMPLE_NAMES):
        email = handle + "@members.zhuji.example"
        if db.scalar(select(User.id).where(User.email == email)):
            continue
        joined = today - timedelta(days=random.randint(1, 105))
        user = User(id=sample_id(handle), email=email, role="user", created_at=at(joined, 10).replace(tzinfo=None))
        db.add(user)
        db.flush()
        added += 1

        def signal(name, date, slot, version="2.6.0", subject=None, category=None, model=None, duration=None):
            db.add(ProductEvent(id=sample_id(f"{handle}/{date}/{slot}/{name}"), owner_user_id=user.id,
                name=name, app_version=version, subject=subject, category=category, model=model, duration_ms=duration,
                created_at=(at(date, 17)+timedelta(minutes=slot)).replace(tzinfo=None)))

        planned_day = joined + timedelta(days=random.randint(0,5))
        previous_subject = None
        if index % 7:
            for sequence in range(1, 40):
                if planned_day > today + timedelta(days=6):
                    break
                if sequence == 4 and index % 5 == 0:
                    planned_day += timedelta(days=32)
                    if planned_day > today + timedelta(days=6):
                        break
                name, movements = TRAININGS[(index+sequence)%len(TRAININGS)]
                offset = (today - planned_day).days
                version = VERSIONS[0 if offset>70 else 1 if offset>45 else 2 if offset>17 else (3 if index%4 else 2)]
                status = "pending" if offset <= 0 else random.choices(["done","partial","skipped","pending"],[70,14,9,7])[0]
                actual = status in {"done","partial"}
                hour, minute = random.choice([7,12,17,18,19,20]), random.choice([0,15,30,45])
                created = max(joined, planned_day-timedelta(days=random.randint(0,4)))
                items = []
                actuals = {}
                for position, (action, reps_mode) in enumerate(movements):
                    weight = float(10 + index%5*2.5 + sequence//6*2.5) if reps_mode and position != 2 else None
                    sets = random.randint(2,4)
                    item = Item(id=f"ex-{sequence}-{position}", action=action, mode="reps" if reps_mode else "time",
                                sets=sets, reps=10 if reps_mode else None, targetSec=35, restSec=45, weightKg=weight)
                    items.append(item)
                    if actual and (status=="done" or position<2):
                        actuals[item.id] = Actual(sets=sets if status=="done" else max(1,sets-1),
                                                  reps=random.randint(7,12) if reps_mode else None, weightKg=weight,
                                                  seconds=random.randint(45,125) if not reps_mode else None)
                event = Event(date=planned_day, status=status, createdAt=at(created, 10),
                              completedAt=at(planned_day,hour)+timedelta(minutes=minute+30) if actual else None,
                              actualDurationSec=random.randrange(22,77)*60 if actual and index%13 else None,
                              workout=WorkoutPayload(id=f"wk-{sequence}", name=name, startTime=f"{hour:02d}:{minute:02d}",
                                                     durationMin=random.choice([35,45,55]),items=items), actuals=actuals or None)
                row = PlanEvent(owner_user_id=user.id, sync_key=f"activity-{sequence}",sync_version=1,sync_sequence=sequence)
                db.add(row)
                store_event(db,row,event,None,[],{})
                user.sync_cursor = sequence
                sessions += 1
                if offset > 0:
                    if sequence == 1:
                        signal("first_plan_synced",created,0,version)
                    for slot,event_name in [(0,"app_open"),(1,"calendar_open"),(2,"workout_open")]:
                        signal(event_name,planned_day,slot,version)
                    if actual:
                        signal("workout_saved",planned_day,10,version)
                        signal("sync_ok",planned_day,11,version)
                        if previous_subject:
                            signal("ai_executed",planned_day,12,version,previous_subject)
                            previous_subject=None
                    if sequence % 7 == 0:
                        signal("report_open",planned_day,13,version)
                    if sequence % 5 == 0:
                        signal("ai_open",planned_day,14,version)
                        subject=f"suggestion-{sequence}"
                        signal("ai_generate",planned_day,15,version,subject)
                        signal("adjustment_started",planned_day,25,version,subject,
                               random.choice(["recent_training","scheduled_review","manual_adjustment"]))
                        failed=(index+sequence)%19==0
                        signal("ai_failure" if failed else "ai_success",planned_day,16,version,
                               category="timeout" if failed else None,model="deepseek-flash",duration=random.randint(800,12800))
                        if not failed:
                            signal("ai_suggested",planned_day,17,version,subject,random.choice(["movement","reschedule","volume","weight"]))
                            if index%4!=0:
                                signal("ai_accepted",planned_day,18,version,subject)
                                signal("ai_applied",planned_day,19,version,subject)
                                previous_subject=subject
                            else:
                                signal("ai_ignored",planned_day,18,version,subject)
                    if sequence % 11 == 0:
                        signal("sync_conflict",planned_day,21,version)
                    if sequence == 3 and index % 3 != 0:
                        signal("goal_created",planned_day,26,version)
                        signal("goal_confirmed",planned_day,27,version)
                        signal(random.choices(["solver_feasible","solver_infeasible","solver_timeout","solver_error"],[76,10,10,4])[0],
                               planned_day,29,version,category=random.choice(["small","medium","large"]),duration=random.randint(80,2400))
                    if sequence == 7 and index % 3 != 0:
                        signal("goal_phase_done",planned_day,26,version)
                    if sequence == 12 and index % 3 != 0:
                        signal("goal_done",planned_day,26,version)
                planned_day += timedelta(days=random.choice([2,2,3,4,5,7]))
        if index % 5:
            visit = min(today, joined + timedelta(days=random.randint(1,48)))
            db.add(AuthAudit(user_id=user.id,event="login",request_id=sample_id(handle+"/login").hex,
                             created_at=at(visit).replace(tzinfo=None)))
    return added,sessions


def main():
    settings = Settings()
    if settings.app_env not in ("development","test") or settings.db_host not in ("127.0.0.1","localhost") or (
        settings.db_name != "fitplan_dev" and not settings.db_name.startswith("fitplan_test_")
    ):
        raise SystemExit("Sample data can only be added to the local development or disposable test database")
    engine = build_engine(settings)
    try:
        with Session(engine) as db, db.begin():
            accounts, trainings=seed(db)
        print(f"Added {accounts} synthetic accounts and {trainings} training sessions")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
