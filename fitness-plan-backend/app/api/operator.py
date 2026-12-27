"""Administrator account settings, user feedback and team operations."""

from datetime import timedelta
from hmac import compare_digest
from secrets import token_urlsafe
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import EmailStr, Field, SecretStr
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.exc import IntegrityError

from app.api.accounts import Admin, Current, Db, limit_attempts
from app.api.auth_schemas import ChangePassword, CurrentPassword, Password
from app.api.product import StrictInput, Version
from app.core.responses import SuccessResponse
from app.core.security import digest_token, hash_password, password_matches, utc_now
from app.models import AIProviderSecret, ApiHour, AdminFactor, AdminInvitation, AppFeedback, AuthAudit, AuthSession, DirectoryView, RegistrationCode, User
from app.services.accounts import account_by_email, audit, change_password, lock_principal, lock_user, replace_password, revoke_sessions, throttle
from app.services.ai_credentials import DEEPSEEK, deepseek_key, key_cipher
from app.services.mfa import cipher, new_secret, use_code, verify_admin_login
from app.services.email_policy import require_allowed

router = APIRouter(tags=["Account settings"])


class DeepSeekSettings(StrictInput):
    api_key: Annotated[SecretStr, Field(min_length=8, max_length=256)]


class Invite(StrictInput):
    email: EmailStr


class Activate(StrictInput):
    token: Annotated[SecretStr, Field(min_length=43, max_length=128)]
    password: Password


class RecoverPassword(Activate):
    otp: Annotated[SecretStr, Field(min_length=6, max_length=6)] | None = None


ADMIN_RECOVERY_TTL = timedelta(minutes=30)


def recovery_key(user_id: UUID) -> bytes:
    return digest_token(f"admin-password-recovery:{user_id}")


class ListingStatus(StrictInput):
    enabled: bool


class CurrentSecret(StrictInput):
    password: CurrentPassword
    otp: Annotated[SecretStr, Field(min_length=6, max_length=6)] | None = None


class ViewInput(StrictInput):
    name: Annotated[str, Field(min_length=1, max_length=80)]
    group: Literal["all", "recent", "trained", "untrained", "inactive", "returned"]
    scope: Literal["all", "live", "demo"]
    start: str = ""
    end: str = ""
    shared: bool = False


class FeedbackInput(StrictInput):
    app_version: Version
    category: Literal["problem", "suggestion", "other"]
    body: Annotated[str, Field(min_length=2, max_length=2000)]


class FeedbackStatus(StrictInput):
    status: Literal["new", "reviewing", "resolved"]


def result(**fields):
    return SuccessResponse(data=fields)


def record(db: Db, principal: Admin, request: Request, event: str) -> None:
    audit(db, event, request.state.request_id, principal.user.id)
    db.commit()


@router.get("/admin/settings/deepseek")
def deepseek_status(_: Admin, db: Db, request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    settings = request.app.state.settings
    row = db.get(AIProviderSecret, DEEPSEEK)
    saved = bool(deepseek_key(settings, row))
    status = ("configured" if saved else "unreadable") if row else ("configured" if saved else "missing")
    return result(status=status, model=settings.ai_model,
                  source="web" if row else "environment" if saved else None,
                  updated_at=row.updated_at.isoformat() + "Z" if row else None)


@router.post("/admin/settings/deepseek")
def save_deepseek(payload: DeepSeekSettings, principal: Admin, db: Db, request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    throttle(db, "admin_deepseek_update", str(principal.user.id), 8)
    lock_principal(db, principal)
    key = payload.api_key.get_secret_value()
    if not key.isascii() or any(not 33 <= ord(char) <= 126 for char in key):
        raise HTTPException(422, "API Key 不能包含空格或控制字符")
    settings = request.app.state.settings
    now = utc_now()
    encrypted = key_cipher(settings).encrypt(key.encode("ascii")).decode("ascii")
    statement = insert(AIProviderSecret).values(provider=DEEPSEEK, ciphertext=encrypted, updated_at=now)
    db.execute(statement.on_duplicate_key_update(ciphertext=statement.inserted.ciphertext,
                                                 updated_at=statement.inserted.updated_at))
    record(db, principal, request, "admin_deepseek_key_saved")
    return result(status="configured", model=settings.ai_model, source="web", updated_at=now.isoformat() + "Z")


@router.get("/admin/system/report")
def system_report(_: Admin, db: Db):
    end = utc_now().replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(hours=23)
    values = {row.bucket: row for row in db.scalars(select(ApiHour).where(ApiHour.bucket >= start))}
    days = []
    for index in range(24):
        hour = start + timedelta(hours=index)
        row = values.get(hour)
        days.append({"date": (hour + timedelta(hours=8)).strftime("%H:00"),
                     "requests": row.requests if row else 0, "errors": row.errors if row else 0,
                     "latency": round(row.duration_ms / row.requests) if row and row.requests else None})
    return result(days=days, requests=sum(row["requests"] for row in days),
                  errors=sum(row["errors"] for row in days))


@router.get("/admin/settings/team")
def team(principal: Admin, db: Db):
    admins = db.scalars(select(User).where(User.role == "admin", User.archived_at.is_(None)).order_by(User.created_at))
    invitations = db.scalars(select(AdminInvitation).where(AdminInvitation.used_at.is_(None))).all()
    factor = db.get(AdminFactor, principal.user.id)
    last_login = db.scalar(select(func.max(AuthAudit.created_at)).where(
        AuthAudit.user_id == principal.user.id, AuthAudit.event == "login",
    ))
    return result(items=[{"id": user.id, "email": user.email, "enabled": user.disabled_at is None} for user in admins],
                  invites=[{"id": item.id, "email": item.email, "expires_at": item.expires_at.isoformat() + "Z"}
                           for item in invitations if item.expires_at > utc_now()],
                  my_email=principal.user.email, my_id=principal.user.id, mfa=bool(factor and factor.enabled),
                  last_login=last_login.isoformat() + "Z" if last_login else None)


@router.post("/admin/settings/invite")
def invite(payload: Invite, principal: Admin, db: Db, request: Request):
    now = utc_now()
    lock_principal(db, principal)
    email = payload.email.casefold()
    require_allowed(db, email)
    if account_by_email(db, email):
        raise HTTPException(409, "这个邮箱已有账号")
    token = token_urlsafe(32)
    row = db.scalar(select(AdminInvitation).where(AdminInvitation.email == email).with_for_update())
    if not row:
        row = AdminInvitation(email=email)
        db.add(row)
    row.token_digest = digest_token(token)
    row.inviter_id = principal.user.id
    row.expires_at = now + timedelta(hours=24)
    row.used_at = None
    try:
        record(db, principal, request, "admin_invite_created")
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "这个邮箱的邀请已更新，请刷新后重试") from None
    return result(token=token, expires_at=row.expires_at.isoformat() + "Z")


@router.post("/admin/settings/password-recovery")
def issue_password_recovery(payload: Invite, principal: Admin, db: Db, request: Request):
    actor_id = principal.user.id
    throttle(db, "admin_password_recovery_issue", str(actor_id), 8)
    target = account_by_email(db, payload.email.casefold())
    if target is None or target.role != "admin":
        raise HTTPException(404, "找不到可恢复的管理员账号")
    if target.id == actor_id:
        raise HTTPException(409, "请在「我的管理员账号」中修改自己的密码")
    target_id = target.id
    # Lock both administrators in the same order for reciprocal recovery requests.
    for user_id in sorted((actor_id, target_id)):
        lock_user(db, user_id)
    lock_principal(db, principal)
    target = lock_user(db, target_id)
    if target is None or target.status != "active" or target.role != "admin" or not target.password_hash:
        raise HTTPException(404, "找不到可恢复的管理员账号")
    token = f"{target.id.hex}.{token_urlsafe(32)}"
    key = recovery_key(target.id)
    row = db.get(RegistrationCode, key, with_for_update=True)
    if row is None:
        row = RegistrationCode(email_key=key, attempts=0)
        db.add(row)
    now = utc_now()
    row.code_digest = digest_token(f"{target.password_hash}:{token}")
    row.sent_at = now
    row.consumed_at = None
    record(db, principal, request, "admin_password_recovery_issued")
    return result(token=token, expires_at=(now + ADMIN_RECOVERY_TTL).isoformat() + "Z")


@router.post("/admin/password-recovery")
def complete_password_recovery(payload: RecoverPassword, db: Db, request: Request):
    limit_attempts(request, db, "admin_password_recovery_complete", 8)
    token = payload.token.get_secret_value()
    invalid = HTTPException(400, "重置链接无效或已过期，请联系管理员生成新链接")
    try:
        target_id = UUID(hex=token.split(".", 1)[0])
    except ValueError:
        raise invalid from None
    target = lock_user(db, target_id)
    if target is None or target.status != "active" or target.role != "admin" or not target.password_hash:
        raise invalid
    row = db.get(RegistrationCode, recovery_key(target.id), with_for_update=True)
    now = utc_now()
    if (row is None or row.consumed_at is not None or row.sent_at + ADMIN_RECOVERY_TTL <= now or
            not compare_digest(row.code_digest, digest_token(f"{target.password_hash}:{token}"))):
        raise invalid
    verify_admin_login(db, target.id, payload.otp.get_secret_value() if payload.otp else None, request.app.state.settings)
    row.consumed_at = now
    replace_password(db, target, hash_password(payload.password.get_secret_value()),
                     "admin_password_recovery_completed", request.state.request_id)
    return result(saved=True)


@router.post("/admin/activate")
def activate(payload: Activate, db: Db, request: Request):
    limit_attempts(request, db, "admin_activate", 8)
    token = digest_token(payload.token.get_secret_value())
    email = db.scalar(select(AdminInvitation.email).where(AdminInvitation.token_digest == token))
    if not email:
        raise HTTPException(400, "邀请无效或已过期")
    require_allowed(db, email)
    row = db.scalar(select(AdminInvitation).where(AdminInvitation.token_digest == token).with_for_update())
    now = utc_now()
    if not row or row.used_at is not None or row.expires_at <= now:
        raise HTTPException(400, "邀请无效或已过期")
    row.used_at = now
    user = User(email=row.email, role="admin", password_hash=hash_password(payload.password.get_secret_value()))
    try:
        db.add(user)
        db.flush()
        audit(db, "admin_invite_activated", request.state.request_id, user.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "这个邮箱已有账号") from None
    return result(activated=True)


@router.post("/admin/settings/invite/{invite_id}/revoke")
def revoke(invite_id: UUID, principal: Admin, db: Db, request: Request):
    row = db.get(AdminInvitation, invite_id, with_for_update=True)
    if not row or row.used_at is not None:
        raise HTTPException(404, "邀请不存在")
    row.expires_at = utc_now()
    record(db, principal, request, "admin_invite_revoked")
    return result(saved=True)


@router.post("/admin/settings/team/{user_id}/status")
def toggle(user_id: UUID, payload: ListingStatus, principal: Admin, db: Db, request: Request):
    admins = db.scalars(select(User).where(User.role == "admin", User.archived_at.is_(None))
                       .order_by(User.id).with_for_update()).all()
    user = next((candidate for candidate in admins if candidate.id == user_id), None)
    if not user:
        raise HTTPException(404, "管理员不存在")
    if not payload.enabled and (user.id == principal.user.id or
                                sum(candidate.disabled_at is None for candidate in admins) <= 1):
        raise HTTPException(409, "无法停用当前账号或最后一个可用管理员")
    user.disabled_at = None if payload.enabled else utc_now()
    if not payload.enabled:
        revoke_sessions(db, user.id)
    record(db, principal, request, "admin_enabled" if payload.enabled else "admin_disabled")
    return result(saved=True)


@router.post("/admin/settings/password")
def update_password(payload: ChangePassword, principal: Admin, db: Db, request: Request):
    change_password(db, principal, payload.current_password.get_secret_value(),
                    payload.new_password.get_secret_value(), request.state.request_id)
    return result(saved=True)


@router.post("/admin/settings/sessions/revoke-others")
def other_sessions(principal: Admin, db: Db, request: Request):
    lock_principal(db, principal)
    db.execute(update(AuthSession).where(AuthSession.owner_user_id == principal.user.id,
        AuthSession.id != principal.session_id, AuthSession.revoked_at.is_(None)).values(revoked_at=utc_now()))
    record(db, principal, request, "admin_other_sessions_revoked")
    return result(saved=True)


def confirm_password(payload: CurrentSecret, principal: Admin, db: Db) -> None:
    throttle(db, "admin_account_settings", str(principal.user.id), 10)
    user = lock_principal(db, principal)
    if not password_matches(user.password_hash, payload.password.get_secret_value()):
        raise HTTPException(401, {"code": "current_password_invalid", "message": "当前密码错误"})


@router.post("/admin/settings/mfa/start")
def setup_mfa(payload: CurrentSecret, principal: Admin, db: Db, request: Request):
    confirm_password(payload, principal, db)
    factor = db.get(AdminFactor, principal.user.id)
    if factor and factor.enabled:
        raise HTTPException(409, "双重验证已启用")
    secret = new_secret()
    encrypted = cipher(request.app.state.settings).encrypt(secret.encode()).decode()
    if factor:
        factor.secret = encrypted
        factor.last_step = None
    else:
        db.add(AdminFactor(user_id=principal.user.id, secret=encrypted, enabled=False))
    db.commit()
    return result(secret=secret)


@router.post("/admin/settings/mfa/{operation}")
def toggle_mfa(operation: Literal["enable", "disable"], payload: CurrentSecret, principal: Admin, db: Db, request: Request):
    confirm_password(payload, principal, db)
    factor = db.get(AdminFactor, principal.user.id, with_for_update=True)
    if not factor or factor.enabled == (operation == "enable"):
        raise HTTPException(409, "双重验证设置状态已变化")
    use_code(factor, payload.otp.get_secret_value() if payload.otp else None, request.app.state.settings)
    if operation == "enable":
        factor.enabled = True
    else:
        db.delete(factor)
    record(db, principal, request, "admin_mfa_enabled" if operation == "enable" else "admin_mfa_disabled")
    return result(saved=True)


@router.get("/admin/settings/audit")
def audit_log(_: Admin, db: Db, event: str = "", actor: UUID | None = None,
              days: int = Query(default=30, ge=1, le=366),
              page: int = Query(default=1, ge=1, le=1_000_000), export: bool = False):
    filters = [User.role == "admin", AuthAudit.created_at >= utc_now() - timedelta(days=days)]
    if event:
        filters.append(AuthAudit.event.startswith(event[:40], autoescape=True))
    if actor:
        filters.append(AuthAudit.user_id == actor)
    total = db.scalar(select(func.count()).select_from(AuthAudit).join(User, AuthAudit.user_id == User.id)
                      .where(*filters))
    page = min(page, max(1, (total + 19) // 20))
    query = (select(AuthAudit, User.email).join(User, AuthAudit.user_id == User.id)
             .where(*filters).order_by(AuthAudit.created_at.desc(), AuthAudit.id.desc()))
    rows = db.execute(query.limit(500) if export else query.limit(20).offset((page - 1) * 20))
    return result(items=[{"id": item.id, "actor": email, "event": item.event,
                          "date": item.created_at.isoformat() + "Z"} for item, email in rows],
                  total=total, page=page)


@router.post("/admin/settings/export")
def export_log(principal: Admin, db: Db, request: Request):
    record(db, principal, request, "admin_report_exported")
    return result(saved=True)


@router.get("/admin/directory-views")
def saved_views(principal: Admin, db: Db):
    rows = db.scalars(select(DirectoryView).where(
        or_(DirectoryView.owner_user_id == principal.user.id, DirectoryView.shared.is_(True))
    ).order_by(DirectoryView.created_at.desc()))
    return result(items=[{"id": row.id, "name": row.name, "shared": row.shared, "filters": row.filters,
                          "mine": row.owner_user_id == principal.user.id} for row in rows])


@router.post("/admin/directory-views")
def add_view(payload: ViewInput, principal: Admin, db: Db):
    db.add(DirectoryView(owner_user_id=principal.user.id, name=payload.name.strip(), shared=payload.shared,
                         filters=payload.model_dump(exclude={"name", "shared"})))
    db.commit()
    return result(saved=True)


@router.post("/admin/directory-views/{view_id}/remove")
def remove_view(view_id: UUID, principal: Admin, db: Db):
    row = db.get(DirectoryView, view_id)
    if not row or row.owner_user_id != principal.user.id:
        raise HTTPException(404, "视图不存在")
    db.delete(row)
    db.commit()
    return result(saved=True)


@router.post("/app/feedback")
def add_feedback(payload: FeedbackInput, principal: Current, db: Db):
    throttle(db, "app_feedback", str(principal.user.id), 5)
    db.add(AppFeedback(owner_user_id=principal.user.id, app_version=payload.app_version,
                       category=payload.category, body=payload.body.strip(), status="new"))
    db.commit()
    return result(saved=True)


@router.get("/admin/feedback")
def feedback(_: Admin, db: Db, version: str = "", category: str = "", status: str = ""):
    query = select(AppFeedback)
    for column, value in [(AppFeedback.app_version, version), (AppFeedback.category, category), (AppFeedback.status, status)]:
        if value:
            query = query.where(column == value)
    rows = db.scalars(query.order_by(AppFeedback.created_at.desc()).limit(200))
    return result(items=[{"id": item.id, "category": item.category, "body": item.body, "status": item.status,
                          "date": item.created_at.isoformat() + "Z", "version": item.app_version} for item in rows])


@router.post("/admin/feedback/{item_id}")
def update_feedback(item_id: UUID, payload: FeedbackStatus, principal: Admin, db: Db, request: Request):
    row = db.get(AppFeedback, item_id, with_for_update=True)
    if not row:
        raise HTTPException(404, "反馈不存在")
    row.status = payload.status
    record(db, principal, request, "admin_feedback_updated")
    return result(saved=True)
