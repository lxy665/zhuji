"""Admin-only product insights and ordinary-user directory."""

from collections import Counter
from datetime import UTC, date, timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import AwareDatetime
from sqlalchemy import delete, func, select, text

from app.api.accounts import Admin, Db
from app.api.auth_schemas import RegistrationEmail
from app.challenge_tables import members as challenge_members
from app.core.responses import SuccessResponse
from app.core.security import digest_token, utc_now
from app.core.database import Base
from app.models import AdminInvitation, AuthAudit, EmailPolicy, PlanEvent, ProductEvent, RegistrationCode, User
from app.services.accounts import audit, lock_user, masked_email
from app.services.email_policy import lock_email
from app.services.registration import keyed_digest
from app.services.insights import chart_data, local_date, user_selection

router = APIRouter(prefix="/admin", tags=["Product insights"])
Scope = Literal["all", "live", "demo"]


def protected(response: Response):
    response.headers["Cache-Control"] = "no-store"


@router.get("/insights")
def insights(_: Admin, db: Db, response: Response, start: date | None = None, end: date | None = None,
             scope: Scope = "all", version: str = "", model: str = "", window: int = Query(default=7, ge=7, le=30),
             suggestion_type: str = "", tasks: str = "") -> SuccessResponse[dict]:
    end = end or local_date(utc_now())
    start = start or end - timedelta(days=29)
    if not 0 <= (end - start).days <= 365:
        raise HTTPException(422, "统计区间需在 1 至 366 天之间")
    protected(response)
    return SuccessResponse(data=chart_data(db, start, end, scope, version, model, window, suggestion_type, tasks))


@router.get("/directory")
def directory(_: Admin, db: Db, response: Response, page: int = Query(default=1, ge=1, le=10000),
              q: str = Query(default="", max_length=254), scope: Scope = "all",
              group: Literal["all", "recent", "trained", "untrained", "inactive", "returned"] = "all",
              start: date | None = None, end: date | None = None, frequency: str = "",
              training_start: date | None = None, training_end: date | None = None) -> SuccessResponse[dict]:
    today = local_date(utc_now())
    filters = user_selection(scope)
    if q:
        try:
            filters.append(User.id == UUID(q))
        except ValueError:
            filters.append(User.email == q.casefold())
    if start:
        filters.append(func.date(User.created_at + text("INTERVAL 8 HOUR")) >= start)
    if end:
        filters.append(func.date(User.created_at + text("INTERVAL 8 HOUR")) <= end)
    users = db.scalars(select(User).where(*filters).order_by(User.created_at.desc(), User.id)).all()
    training = {}
    for owner, recorded in db.execute(select(PlanEvent.owner_user_id, PlanEvent.completed_at).where(
        PlanEvent.owner_user_id.in_(select(User.id).where(*filters)), PlanEvent.deleted_at.is_(None),
        PlanEvent.status.in_(["done", "partial"]), PlanEvent.completed_at.is_not(None),
    )):
        training.setdefault(owner, []).append(local_date(recorded))
    login = dict(db.execute(select(AuthAudit.user_id, func.max(AuthAudit.created_at)).where(
        AuthAudit.event == "login", AuthAudit.user_id.in_(select(User.id).where(*filters)),
    ).group_by(AuthAudit.user_id)).all())
    result = []
    for user in users:
        dates = training.get(user.id, [])
        joined = local_date(user.created_at)
        last_training = max(dates, default=None)
        start_filter = training_start or today - timedelta(days=29)
        end_filter = training_end or today
        count = sum(start_filter <= day <= end_filter for day in dates)
        bucket = "0" if not count else "1" if count == 1 else "2-3" if count <= 3 else "4+"
        ordered = sorted(set(dates))
        groups = {
            "all": True, "recent": (today - joined).days < 7, "trained": bool(dates),
            "untrained": not dates and (today - joined).days >= 7,
            "inactive": last_training is not None and (today - last_training).days >= 30,
            "returned": any(start_filter <= day <= end_filter and (day - previous).days >= 30
                            for previous, day in zip(ordered, ordered[1:])),
        }
        if not groups[group] or (frequency and bucket != frequency):
            continue
        result.append({"id": user.id, "email": masked_email(user.email), "nickname": user.nickname, "created_at": joined,
                       "last_login": local_date(login[user.id]) if user.id in login else None,
                       "last_training": last_training, "training": count})
    items = result[(page - 1) * 20:page * 20]
    unnamed = [item["id"] for item in items if not item["nickname"]]
    aliases = {}
    if unnamed:
        first_joined = challenge_members.c.periods[0][0].as_string()
        for user_id, alias in db.execute(select(challenge_members.c.user_id, challenge_members.c.alias)
                .where(challenge_members.c.user_id.in_(unnamed))
                .order_by(first_joined, challenge_members.c.challenge_id)):
            aliases.setdefault(user_id, alias)
    for item in items:
        if not item["nickname"]:
            user_id = item["id"]
            code = digest_token(f"directory-nickname:{user_id}").hex()[:10].upper()
            item["nickname"] = aliases.get(user_id, f"训练伙伴 {code}")
    protected(response)
    return SuccessResponse(data={"items": items, "total": len(result), "page": page})


def ordinary_account(db: Db, user_id: UUID) -> User:
    user = db.get(User, user_id)
    if user is None or user.role != "user" or user.archived_at is not None:
        raise HTTPException(404, "用户不存在")
    return user


@router.get("/directory/{user_id}")
def account_detail(user_id: UUID, _: Admin, db: Db, response: Response) -> SuccessResponse[dict]:
    user = ordinary_account(db, user_id)
    today = local_date(utc_now())
    attended = Counter(local_date(row) for row in db.scalars(select(PlanEvent.completed_at).where(
        PlanEvent.owner_user_id == user.id, PlanEvent.deleted_at.is_(None), PlanEvent.status.in_(["done", "partial"]),
        PlanEvent.completed_at.is_not(None),
    )))
    login = db.scalar(select(func.max(AuthAudit.created_at)).where(AuthAudit.user_id == user.id, AuthAudit.event == "login"))
    events = Counter(db.scalars(select(ProductEvent.name).where(ProductEvent.owner_user_id == user.id)))
    trend = [attended[today - timedelta(days=29-index)] for index in range(30)]
    protected(response)
    return SuccessResponse(data={
        "id": user.id, "email": masked_email(user.email), "created_at": local_date(user.created_at),
        "last_training": max(attended, default=None), "last_login": local_date(login) if login else None,
        "training_count": sum(trend), "days_active": sum(value > 0 for value in trend), "trend": trend, "events": dict(events),
    })


@router.get("/directory/{user_id}/email")
def reveal_email(user_id: UUID, principal: Admin, db: Db, request: Request, response: Response,
                 scope: Literal["directory", "operations"] = "directory") -> SuccessResponse[dict]:
    if scope == "directory":
        user = ordinary_account(db, user_id)
    else:
        # Administrators can already see team addresses in the authorized team view.
        user = db.get(User, user_id)
        if user is None or user.archived_at is not None or user.role not in ("user", "admin"):
            raise HTTPException(404, "账号不存在")
    audit(db, f"admin_email_view:{user.id.hex[:16]}", request.state.request_id, principal.user.id)
    db.commit()
    protected(response)
    return SuccessResponse(data={"email": user.email})


@router.post("/directory/{user_id}/{operation}")
def remove_user(user_id: UUID, operation: Literal["delete", "block"], principal: Admin, db: Db,
                request: Request, response: Response) -> SuccessResponse[dict]:
    account = ordinary_account(db, user_id)
    address = account.email
    policy = lock_email(db, address)
    account = lock_user(db, user_id)
    if not account or account.role != "user" or account.email != address:
        raise HTTPException(404, "用户不存在")
    if operation == "block":
        policy.blocked_at = utc_now()
        policy.blocked_email = address
    settings = request.app.state.settings
    db.execute(delete(RegistrationCode).where(RegistrationCode.email_key.in_([
        keyed_digest(settings, "address", address),
        keyed_digest(settings, "address", address, channel="login"),
    ])))
    db.execute(delete(AdminInvitation).where(AdminInvitation.email == address, AdminInvitation.used_at.is_(None)))
    for table in reversed(Base.metadata.sorted_tables):
        if table is User.__table__:
            continue
        for column in table.columns:
            if any(key.target_fullname == "users.id" for key in column.foreign_keys):
                db.execute(delete(table).where(column == user_id))
    db.execute(delete(User).where(User.id == user_id))
    event = "admin_user_blocked" if operation == "block" else "admin_user_deleted"
    audit(db, f"{event}:{user_id.hex[:12]}", request.state.request_id, principal.user.id)
    db.commit()
    protected(response)
    return SuccessResponse(data={"status": operation})

class UnblockEmail(RegistrationEmail):
    blocked_at: AwareDatetime | None = None


@router.get("/blocked-emails")
def blocked_emails(_: Admin, db: Db, response: Response,
                   page: int = Query(default=1, ge=1, le=10000)) -> SuccessResponse[dict]:
    blocked = EmailPolicy.blocked_at.is_not(None)
    named = EmailPolicy.blocked_email.is_not(None)
    page_size = 20
    emails = db.scalars(select(EmailPolicy).where(blocked, named)
                        .order_by(EmailPolicy.blocked_at.desc(), EmailPolicy.email_digest)
                        .offset((page - 1) * page_size).limit(page_size))
    items = [{"email": row.blocked_email, "blocked_at": row.blocked_at.replace(tzinfo=UTC)} for row in emails]
    total = db.scalar(select(func.count()).select_from(EmailPolicy).where(blocked, named))
    legacy_count = db.scalar(select(func.count()).select_from(EmailPolicy)
                             .where(blocked, EmailPolicy.blocked_email.is_(None)))
    protected(response)
    return SuccessResponse(data={"items": items, "total": total, "page": page, "legacy_count": legacy_count})


@router.post("/blocked-emails/unblock")
def unblock_email(payload: UnblockEmail, principal: Admin, db: Db,
                  request: Request, response: Response) -> SuccessResponse[dict]:
    key = digest_token(payload.email.casefold())
    policy = db.get(EmailPolicy, key, with_for_update=True)
    if policy is None or policy.blocked_at is None:
        raise HTTPException(404, "该邮箱当前不在拉黑名单中")
    expected = payload.blocked_at.astimezone(UTC).replace(tzinfo=None) if payload.blocked_at else None
    if policy.blocked_email is not None and expected != policy.blocked_at:
        raise HTTPException(409, "拉黑记录已更新，请刷新名单后重新确认")
    policy.blocked_at = None
    policy.blocked_email = None
    audit(db, "admin_email_unblocked:" + key.hex()[:12], request.state.request_id, principal.user.id)
    db.commit()
    protected(response)
    return SuccessResponse(data={"status": "unblocked"})
