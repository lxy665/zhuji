"""Cycle challenges scored from persisted training, with members-only rankings."""
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from secrets import token_hex
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import Field, StringConstraints, model_validator
from sqlalchemy import Numeric, and_, case, cast, delete, func, insert, or_, select, update
from sqlalchemy.exc import IntegrityError

from app.api.accounts import Admin, Current, Db
from app.api.auth_schemas import Input
from app.challenge_tables import challenges, events, members, scores
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import ActualEntry, ExerciseItem, PlanEvent, User
from app.services.accounts import lock_principal, masked_email, throttle
from app.services.challenge_codes import new_code
from app.services.insights import LOCAL_OFFSET, local_date
from app.services.operations import operation

router = APIRouter(prefix="/challenges", tags=["Training challenges"])
admin_router = APIRouter(prefix="/admin/challenges", tags=["Admin challenges"])


class CreateChallenge(Input):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    start_date: date
    end_date: date
    visibility: Literal["invite", "public"] = "invite"
    target_metric: Literal["sessions", "volume"]
    target: Annotated[Decimal, Field(ge=1, le=10_000_000, decimal_places=3)]

    @model_validator(mode="after")
    def validate_rules(self):
        if self.target_metric == "sessions" and self.target != self.target.to_integral_value():
            raise ValueError("目标场数必须是整数")
        return self


class JoinChallenge(Input):
    code: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^(?:[A-Za-z]{6}|[A-Fa-f0-9]{16})$")]


def row_for(db, challenge_id, *, lock=False):
    statement = select(challenges).where(challenges.c.id == challenge_id)
    row = db.execute(statement.with_for_update() if lock else statement).mappings().first()
    if not row:
        raise HTTPException(404, "找不到这个挑战")
    return row


def member_key(challenge_id, user_id):
    return and_(members.c.challenge_id == challenge_id, members.c.user_id == user_id)


def summary(row):
    return {key: row[key] for key in ("id", "name", "start_date", "end_date", "visibility",
                                      "target_metric", "target", "rule_version")}


def add_member(db, challenge_id, user_id, now):
    key = member_key(challenge_id, user_id)
    existing = db.execute(select(members).where(key).with_for_update()).mappings().first()
    if existing and existing["left_at"] is None:
        return False
    opened = [now.isoformat(timespec="microseconds"), None]
    if existing:
        db.execute(update(members).where(key).values(periods=[*existing["periods"], opened], left_at=None))
    else:
        enrolled = db.scalars(select(members.c.user_id).where(members.c.challenge_id == challenge_id).with_for_update()).all()
        count = len(enrolled)
        if count >= 100:
            raise HTTPException(409, "挑战成员已满")
        db.execute(insert(members).values(challenge_id=challenge_id, user_id=user_id,
                                          alias="训练伙伴 " + token_hex(5).upper(), periods=[opened]))
    return True


@router.get("")
def listing(db: Db, principal: Current):
    user = principal.user.id
    mine = db.execute(select(challenges).join(members, members.c.challenge_id == challenges.c.id)
                      .where(members.c.user_id == user, members.c.left_at.is_(None))
                      .order_by(challenges.c.end_date.desc(), challenges.c.id)).mappings()
    own = [{**summary(row), "created_by_me": row["creator_id"] == user, "joined": True} for row in mine]
    joined = {row["id"] for row in own}
    public = db.execute(select(challenges).where(challenges.c.visibility == "public",
                        or_(challenges.c.creator_id == user, challenges.c.end_date >= local_date(utc_now())),
                        or_(challenges.c.creator_id == user, challenges.c.id.not_in(joined)))
                        .order_by(challenges.c.created_at.desc(), challenges.c.id).limit(100)).mappings()
    return SuccessResponse(data={"mine": own, "public": [
        {**summary(row), "created_by_me": row["creator_id"] == user, "joined": row["id"] in joined}
        for row in public]})


@router.post("")
def create(payload: CreateChallenge, db: Db, principal: Current, request: Request):
    lock_principal(db, principal)
    now = utc_now()
    if payload.start_date < local_date(now) or payload.end_date < payload.start_date:
        raise HTTPException(422, "请选择从今天或之后开始且结束日期不早于开始日期的挑战")
    challenge_id = uuid4()
    for _ in range(8):
        try:
            with db.begin_nested():
                db.execute(insert(challenges).values(id=challenge_id, creator_id=principal.user.id,
                    invite_code=new_code(), rule_version=1, **payload.model_dump()))
            break
        except IntegrityError:
            continue
    else:
        raise HTTPException(409, "暂时无法生成分享码，请重试")
    add_member(db, challenge_id, principal.user.id, now)
    db.commit()
    operation(request, resource_id=challenge_id)
    return SuccessResponse(data={"id": challenge_id})


def code_matches(code):
    return or_(challenges.c.invite_code == code.upper(), challenges.c.legacy_code == code.lower())


@router.post("/invite-preview")
def invite_preview(payload: JoinChallenge, db: Db, principal: Current):
    throttle(db, "challenge_code", str(principal.user.id), 25)
    row = db.execute(select(challenges).where(code_matches(payload.code))).mappings().first()
    if not row:
        raise HTTPException(404, "邀请码无效")
    return SuccessResponse(data=summary(row))


def join_row(row, db, principal, request):
    now = utc_now()
    if local_date(now) > row["end_date"]:
        raise HTTPException(409, "挑战已结束")
    joined = add_member(db, row["id"], principal.user.id, now)
    db.commit()
    operation(request, resource_id=row["id"], skip=not joined)
    return SuccessResponse(data={"id": row["id"]})


@router.post("/join")
def join(payload: JoinChallenge, db: Db, principal: Current, request: Request):
    throttle(db, "challenge_join", str(principal.user.id), 25)
    lock_principal(db, principal)
    row = db.execute(select(challenges).where(code_matches(payload.code))
                     .with_for_update()).mappings().first()
    if not row:
        raise HTTPException(404, "邀请码无效")
    return join_row(row, db, principal, request)


@router.post("/{challenge_id}/join")
def join_public(challenge_id: UUID, db: Db, principal: Current, request: Request):
    lock_principal(db, principal)
    row = row_for(db, challenge_id, lock=True)
    if row["visibility"] != "public":
        raise HTTPException(403, "此挑战需要邀请码")
    return join_row(row, db, principal, request)


@router.post("/{challenge_id}/leave")
def leave(challenge_id: UUID, db: Db, principal: Current, request: Request):
    lock_principal(db, principal)
    row_for(db, challenge_id, lock=True)
    key = member_key(challenge_id, principal.user.id)
    member = db.execute(select(members).where(key).with_for_update()).mappings().first()
    if not member or member["left_at"]:
        raise HTTPException(403, "你当前不是挑战成员")
    now = utc_now()
    periods = member["periods"]
    db.execute(update(members).where(key).values(left_at=now,
        periods=[*periods[:-1], [periods[-1][0], now.isoformat(timespec="microseconds")]]))
    db.commit()
    operation(request, resource_id=challenge_id)
    return SuccessResponse(data={"left": True})


def earned_training(db, challenge, active):
    if not active:
        return {}
    windows = {member["user_id"]: [(datetime.fromisoformat(start), datetime.fromisoformat(end) if end else None)
               for start, end in member["periods"]] for member in active}
    start = datetime.combine(challenge["start_date"], time.min) - LOCAL_OFFSET
    until = (datetime.combine(challenge["end_date"], time.max) if challenge["end_date"] == date.max else
             datetime.combine(challenge["end_date"] + timedelta(days=1), time.min)) - LOCAL_OFFSET
    if challenge["rule_version"] != 1:
        raise HTTPException(409, {"code": "challenge_rule_unsupported", "message": "暂不支持此挑战的规则版本"})
    volume = func.sum(case((ExerciseItem.mode == "reps",
        cast(func.coalesce(ActualEntry.reps, 0), Numeric(22, 0)) * ActualEntry.sets *
        func.coalesce(ActualEntry.weight_kg, 0)), else_=0))
    statement = (
        select(PlanEvent.id, PlanEvent.owner_user_id, PlanEvent.completed_at, volume.label("volume"))
        .join(ActualEntry, and_(ActualEntry.plan_event_id == PlanEvent.id, ActualEntry.owner_user_id == PlanEvent.owner_user_id))
        .join(ExerciseItem, ExerciseItem.id == ActualEntry.exercise_item_id)
        .where(PlanEvent.owner_user_id.in_(windows), PlanEvent.deleted_at.is_(None), PlanEvent.status == "done",
               PlanEvent.completed_at >= start, PlanEvent.completed_at < until, PlanEvent.completed_at <= utc_now(),
               ActualEntry.sets > 0, ExerciseItem.deleted_at.is_(None))
        .group_by(PlanEvent.id, PlanEvent.owner_user_id, PlanEvent.completed_at)
    )
    return {e.id: (e.owner_user_id, e.volume) for e in db.execute(statement)
            if any(first <= e.completed_at and (last is None or e.completed_at < last)
                   for first, last in windows[e.owner_user_id])}


def recalculate(db, challenge, active):
    """Read confirmed records and reconcile the receipt ledger under the challenge row lock."""
    cid = challenge["id"]
    earned = earned_training(db, challenge, active)
    current = {e.plan_event_id: (e.user_id, e.volume) for e in db.execute(
        select(events).where(events.c.challenge_id == cid))}
    removed = current.keys() - earned.keys()
    if removed:
        db.execute(delete(events).where(events.c.challenge_id == cid, events.c.plan_event_id.in_(removed)))
    additions = []
    for event_id, (user, amount) in earned.items():
        if event_id not in current:
            additions.append(dict(challenge_id=cid, plan_event_id=event_id, user_id=user, volume=amount))
        elif current[event_id] != (user, amount):
            db.execute(update(events).where(events.c.challenge_id == cid, events.c.plan_event_id == event_id)
                       .values(user_id=user, volume=amount))
    if additions:
        db.execute(insert(events), additions)

    totals = {row.user_id: (row.sessions, row.volume) for row in db.execute(
        select(events.c.user_id, func.count().label("sessions"), func.sum(events.c.volume).label("volume"))
        .where(events.c.challenge_id == cid).group_by(events.c.user_id))}
    db.execute(delete(scores).where(scores.c.challenge_id == cid))
    if active:
        db.execute(insert(scores), [dict(challenge_id=cid, user_id=m["user_id"], sessions=sessions, volume=amount)
            for m in active for sessions, amount in [totals.get(m["user_id"], (0, Decimal(0)))]])
    return totals


def ranked(active, totals, metric, goal_metric, target, caller):
    index = 0 if metric == "sessions" else 1
    by_member = [(m, *totals.get(m["user_id"], (0, Decimal(0)))) for m in active]
    by_member.sort(key=lambda entry: (-entry[index + 1], entry[0]["alias"]))
    rows, previous, rank = [], None, 0
    for position, (member, count, volume) in enumerate(by_member, 1):
        value = (count, volume)[index]
        if value != previous:
            rank, previous = position, value
        rows.append({"rank": rank, "alias": member["alias"], "nickname": member.get("nickname"), "sessions": count, "volume": volume,
                     "self": member["user_id"] == caller, "reached": (count if goal_metric == "sessions" else volume) >= target})
    return rows


@router.get("/{challenge_id}")
def detail(challenge_id: UUID, db: Db, principal: Current):
    user = principal.user.id
    # Authentication already read from MySQL. Start a new snapshot after taking the challenge lock.
    db.rollback()
    row = row_for(db, challenge_id, lock=True)
    active = db.execute(select(members, User.nickname, User.avatar_data).join(User, User.id == members.c.user_id).where(
        User.archived_at.is_(None), User.disabled_at.is_(None), members.c.challenge_id == challenge_id,
        members.c.left_at.is_(None))).mappings().all()
    if not any(m["user_id"] == user for m in active):
        raise HTTPException(403, "加入挑战后才可以查看成员榜")
    totals = recalculate(db, row, active)
    session_board = ranked(active, totals, "sessions", row["target_metric"], row["target"], user)
    volume_board = ranked(active, totals, "volume", row["target_metric"], row["target"], user)
    answer = {**summary(row), "invite_code": row["invite_code"] if user == row["creator_id"] else None,
              "sessions_board": session_board, "volume_board": volume_board,
              "avatars": {m["alias"]: m["avatar_data"] for m in active if m["avatar_data"]},
              "reached": sum(item["reached"] for item in session_board), "updated_at": utc_now().isoformat() + "Z"}
    db.commit()
    return SuccessResponse(data=answer)


def challenge_page(total, columns, page):
    size = 3 * columns
    pages = max(1, (total + size - 1) // size)
    current = min(page, pages)
    return current, pages, (current - 1) * size, size


def card_summaries(db, rows):
    by_challenge = {}
    if rows:
        enrolled = db.execute(select(members).join(User, User.id == members.c.user_id).where(
            members.c.challenge_id.in_([row["id"] for row in rows]), members.c.left_at.is_(None),
            User.archived_at.is_(None), User.disabled_at.is_(None))).mappings()
        for member in enrolled:
            by_challenge.setdefault(member["challenge_id"], []).append(member)
    cards = []
    for row in rows:
        active = by_challenge.get(row["id"], [])
        totals = {}
        earned = earned_training(db, row, active) if row["rule_version"] == 1 else {}
        for user, amount in earned.values():
            sessions, volume = totals.get(user, (0, Decimal(0)))
            totals[user] = (sessions + 1, volume + amount)
        index = 0 if row["target_metric"] == "sessions" else 1
        reached = sum(total[index] >= row["target"] for total in totals.values())
        cards.append({**summary(row), "owner": row["nickname"] or row["email"],
                      "created_at": row["created_at"].replace(tzinfo=UTC),
                      "members": len(active), "reached": reached,
                      "score_available": row["rule_version"] == 1})
    return cards


@admin_router.get("")
def admin_listing(
    db: Db, _: Admin, visibility: Literal["all", "public", "invite"] = "all",
    columns: Annotated[int, Query(ge=1, le=5)] = 4, page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    sort: Literal["newest", "oldest", "members", "reached", "rate", "ending"] = "newest",
    q: Annotated[str, Query(max_length=80)] = "",
):
    by_visibility = dict(db.execute(select(challenges.c.visibility, func.count())
                                    .group_by(challenges.c.visibility)).tuples().all())
    public, invite = by_visibility.get("public", 0), by_visibility.get("invite", 0)
    active = (members.c.left_at.is_(None), User.archived_at.is_(None), User.disabled_at.is_(None))
    people = db.scalar(select(func.count(func.distinct(members.c.user_id))).select_from(members)
                       .join(User, User.id == members.c.user_id).where(*active))
    by_metric = dict(db.execute(select(challenges.c.target_metric, func.count())
                                .group_by(challenges.c.target_metric)).tuples().all())
    base = select(challenges, User.email, User.nickname).join(User, User.id == challenges.c.creator_id)
    if visibility != "all":
        base = base.where(challenges.c.visibility == visibility)
    for term in q.split():
        base = base.where(or_(challenges.c.name.icontains(term, autoescape=True),
                             User.nickname.icontains(term, autoescape=True),
                             User.email.icontains(term, autoescape=True)))
    matches = db.scalar(select(func.count()).select_from(base.subquery()))
    current, pages, offset, limit = challenge_page(matches, columns, page)
    tie = (challenges.c.created_at.desc(), challenges.c.id)
    if sort in ("reached", "rate"):
        ordered = card_summaries(db, db.execute(base.order_by(*tie)).mappings().all())
        ordered.sort(key=(lambda row: row["reached"]) if sort == "reached"
                     else (lambda row: row["reached"] / row["members"] if row["members"] else 0), reverse=True)
        cards = ordered[offset:offset + limit]
    else:
        primary = {"newest": (), "oldest": (challenges.c.created_at,),
                   "ending": (challenges.c.end_date,), "members": ()}[sort]
        if sort == "members":
            member_count = select(members.c.challenge_id, func.count().label("count")).join(
                User, User.id == members.c.user_id).where(*active).group_by(members.c.challenge_id).subquery()
            base = base.outerjoin(member_count, member_count.c.challenge_id == challenges.c.id)
            primary = (func.coalesce(member_count.c.count, 0).desc(),)
        cards = card_summaries(db, db.execute(base.order_by(*primary, *tie).offset(offset).limit(limit)).mappings().all())
    return SuccessResponse(data={"total": public + invite, "public": public, "people": people, "by_metric": by_metric,
                                 "items": cards, "matches": matches, "page": current, "pages": pages})


@admin_router.get("/{challenge_id}")
def admin_detail(challenge_id: UUID, db: Db, _: Admin):
    db.rollback()
    row = row_for(db, challenge_id, lock=True)
    owner = db.get(User, row["creator_id"])
    participants = db.execute(select(members, User.nickname, User.email).join(User, User.id == members.c.user_id)
                              .where(members.c.challenge_id == challenge_id, User.archived_at.is_(None), User.disabled_at.is_(None))).mappings().all()
    active = [member for member in participants if member["left_at"] is None]
    totals = recalculate(db, row, active)
    members_summary = []
    reached = 0
    for member in participants:
        count, volume = totals.get(member["user_id"], (0, Decimal(0)))
        qualified = member["left_at"] is None and (count if row["target_metric"]=="sessions" else volume) >= row["target"]
        reached += int(qualified)
        members_summary.append({"user_id": member["user_id"], "email": masked_email(member["email"]),
                                "alias": member["alias"], "nickname": member["nickname"],
                                "left": member["left_at"] is not None,
                                "sessions": count, "volume": volume, "reached": qualified})
    db.commit()
    return SuccessResponse(data={**summary(row),"owner":owner.nickname or owner.email if owner else None,
                                 "members":members_summary,"reached":reached})
