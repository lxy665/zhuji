"""Populate local showcase charts using only existing synthetic accounts."""
from datetime import datetime, timedelta
from random import Random

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.challenge_tables import challenges, members
from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import utc_now
from app.models import OperationEvent, User
from app.seed_samples import SAMPLE_NAMES, sample_id

RUN = "operations-showcase/v1/"


def seed(db: Session) -> dict[str, int]:
    expected = {sample_id(name): name + "@members.zhuji.example" for name in SAMPLE_NAMES}
    people = {user.id: user for user in db.scalars(select(User).where(
        User.id.in_(expected), User.role == "user", User.archived_at.is_(None), User.disabled_at.is_(None)
    ).order_by(User.id)) if user.email == expected[user.id]}
    if len(people) < 8:
        raise RuntimeError("已有演示账号不足，未写入数据")
    rng = Random(97241)
    now = utc_now()
    counts: dict[str, int] = {}

    def add(key, owner, when, area, step, outcome="success", *, status=200,
            resource=None, detail=None, solver=None, task_band=None):
        request_id = sample_id(RUN + key).hex
        event_rng = Random(request_id)
        if when < owner.created_at or when > now or db.get(OperationEvent, request_id) is not None:
            return
        solver_ms = event_rng.randint(78, 3_400) if solver else None
        db.add(OperationEvent(
            request_id=request_id, created_at=when, owner_id=owner.id, area=area, step=step,
            outcome=outcome, http_status=status, duration_ms=(solver_ms or 0) + event_rng.randint(35, 470),
            app_version=event_rng.choice(("3.2.0", "3.2.0", "3.1.1")), resource_id=resource, detail_code=detail,
            solver_status=solver, solver_ms=solver_ms, task_band=task_band,
        ))
        counts[area] = counts.get(area, 0) + 1

    for index in range(19):
        when = now - timedelta(days=1 + index * 1.25, hours=rng.randrange(1, 7))
        eligible = [person for person in people.values() if person.created_at <= when]
        if len(eligible) < 5:
            continue
        creator, *viewers = rng.sample(eligible, rng.randint(3, 5))
        resource = sample_id(RUN + f"share/{index}")
        add(f"share/{index}/create", creator, when, "share", "create", resource=resource)
        for slot, viewer in enumerate(viewers):
            opened = when + timedelta(minutes=40 + slot * rng.randint(16, 160))
            add(f"share/{index}/preview/{slot}", viewer, opened, "share", "preview", resource=resource)
            if (index + slot) % 4 in (0, 1):
                add(f"share/{index}/copy/{slot}", viewer, opened + timedelta(minutes=4), "share", "copy", resource=resource)
        if index % 3 == 0:
            add(f"share/{index}/calendar", viewers[-1], when + timedelta(hours=6), "share", "calendar_copy")

        solver = "infeasible" if index % 7 == 5 else "timeout" if index % 9 == 3 else "feasible"
        add(f"solver/{index}", creator, when - timedelta(hours=1), "solver", "initial", solver,
            solver=solver, task_band=("small", "medium", "large")[index % 3])
        if index % 2 == 0:
            outcome = "infeasible" if index % 6 == 4 else "pending"
            preview_at = when + timedelta(hours=8)
            add(f"replan/{index}/preview", creator, preview_at, "replan", "preview", outcome,
                solver="feasible" if outcome == "pending" else "infeasible", task_band="small")
            if outcome == "pending":
                add(f"replan/{index}/decision", creator, preview_at + timedelta(minutes=13), "replan", "decision",
                    "rejected" if index % 6 == 2 else "accepted")

    challenge_rows = db.execute(select(challenges.c.id, challenges.c.creator_id, challenges.c.created_at)
                                .where(challenges.c.creator_id.in_(people)).order_by(challenges.c.id))
    for challenge_id, creator_id, created_at in challenge_rows:
        if created_at < now - timedelta(days=32):
            continue
        add(f"challenge/{challenge_id}/create", people[creator_id], created_at, "challenge", "create", resource=challenge_id)
        for owner_id, periods, left_at in db.execute(select(members.c.user_id, members.c.periods, members.c.left_at)
                                                    .where(members.c.challenge_id == challenge_id, members.c.user_id.in_(people))
                                                    .order_by(members.c.user_id)):
            if owner_id == creator_id or not periods:
                continue
            owner = people[owner_id]
            first = datetime.fromisoformat(periods[0][0]).replace(tzinfo=None)
            add(f"challenge/{challenge_id}/join/{owner_id}", owner, first, "challenge", "join", resource=challenge_id)
            if left_at:
                add(f"challenge/{challenge_id}/leave/{owner_id}", owner, left_at, "challenge", "leave", resource=challenge_id)
    return counts


if __name__ == "__main__":
    import sys

    settings = Settings()
    if sys.argv[1:] != ["--local-showcase"] or settings.db_host not in ("mysql", "localhost", "127.0.0.1"):
        raise SystemExit("请仅在本机 Docker 展示环境执行，并传入 --local-showcase")
    with Session(build_engine(settings)) as session, session.begin():
        print(seed(session))
