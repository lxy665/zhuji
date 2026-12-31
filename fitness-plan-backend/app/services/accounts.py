from dataclasses import dataclass
from datetime import timedelta
from hmac import compare_digest
from math import ceil
from secrets import token_urlsafe
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.auth_schemas import Tokens
from app.core.config import Settings
from app.core.security import (
    decode_access, digest_token, encode_access, hash_password, login_required, password_matches,
    signing_key, utc_now,
)
from app.services.mfa import verify_admin_login
from app.models import AppPresence, AuthAudit, AuthSession, AuthThrottle, User, UserProfile


@dataclass(frozen=True)
class Principal:
    user: User
    session_id: UUID


def masked_email(email: str) -> str:
    local, separator, domain = email.partition("@")
    return f"{local[:1]}***@{domain}" if separator and local and domain else "***"


def account_by_email(db: Session, email: str) -> User | None:
    row = db.scalar(select(User).where(User.email == email.casefold()))
    return row if row is not None and row.email.casefold() == email.casefold() else None


def audit(db: Session, event: str, request_id: str, user_id: UUID | None = None) -> None:
    db.add(AuthAudit(event=event, request_id=request_id, user_id=user_id))


def throttle(db: Session, scope: str, source: str, limit: int) -> None:
    now = utc_now()
    key = digest_token(f"{scope}:{source}")
    statement = insert(AuthThrottle).values(key=key, window_started_at=now, attempts=0)
    db.execute(statement.on_duplicate_key_update(key=statement.inserted.key))
    row = db.get_one(AuthThrottle, key, with_for_update=True)
    elapsed = max(0, (now - row.window_started_at).total_seconds())
    if elapsed >= 60:
        row.window_started_at = now
        row.attempts = 0
        elapsed = 0
    if row.attempts >= limit:
        db.rollback()
        raise HTTPException(429, "操作太频繁，请稍后重试", headers={"Retry-After": str(max(1, ceil(60 - elapsed)))})
    row.attempts += 1
    db.commit()


def register(db: Session, email: str, password: str, request_id: str) -> None:
    user = User(email=email.casefold(), password_hash=hash_password(password), role="user")
    try:
        with db.begin_nested():
            db.add(user)
            db.flush()
    except IntegrityError as exc:
        if exc.orig.args[0] != 1062:
            raise
        db.commit()
        return
    audit(db, "register", request_id, user.id)
    db.commit()


def valid_session(login_session: AuthSession | None, user_id: UUID) -> bool:
    return (
        login_session is not None
        and login_session.owner_user_id == user_id
        and login_session.revoked_at is None
        and login_session.expires_at > utc_now()
    )


def session_error(login_session: AuthSession | None) -> HTTPException:
    if login_session is not None and login_session.revoke_reason == "session_replaced":
        return HTTPException(
            401, {"code": "session_replaced", "message": "此账号已在另一台设备登录，请重新登录。"},
            headers={"WWW-Authenticate": "Bearer"},
        )
    return login_required("登录已失效，请重新登录")


def authenticate(db: Session, token: str, settings: Settings) -> Principal:
    user_id, session_id = decode_access(token, settings)
    found = db.execute(
        select(User, AuthSession)
        .join(AuthSession, AuthSession.owner_user_id == User.id)
        .where(User.id == user_id, AuthSession.id == session_id)
    ).one_or_none()
    if found is None:
        raise login_required()
    user, login_session = found
    if user.status != "active":
        raise login_required()
    if not valid_session(login_session, user.id):
        raise session_error(login_session)
    return Principal(user, session_id)


def lock_user(db: Session, user_id: UUID) -> User | None:
    return db.get(User, user_id, populate_existing=True, with_for_update=True)


def lock_principal(db: Session, principal: Principal) -> User:
    user = lock_user(db, principal.user.id)
    login_session = db.get(AuthSession, principal.session_id, populate_existing=True, with_for_update=True)
    if user is None or user.status != "active":
        raise login_required()
    if not valid_session(login_session, user.id):
        raise session_error(login_session)
    return user


def issue_tokens(login_session: AuthSession, settings: Settings) -> Tokens:
    now = utc_now()
    expires = min(now + timedelta(seconds=settings.auth_access_seconds), login_session.expires_at)
    access = encode_access(login_session.owner_user_id, login_session.id, now, expires, settings)
    refresh_token = token_urlsafe(32)
    login_session.refresh_digest = digest_token(refresh_token)
    return Tokens(
        access_token=access,
        refresh_token=refresh_token,
        expires_in=max(0, int((expires - now).total_seconds())),
    )


def login(db: Session, email: str, password: str, settings: Settings, request_id: str,
          *, role: str, otp: str | None = None) -> Tokens:
    signing_key(settings)
    candidate = account_by_email(db, email)
    observed_hash = candidate.password_hash if candidate else None
    matches = password_matches(observed_hash, password)
    user = lock_user(db, candidate.id) if matches and candidate else None
    if user is None or user.status != "active" or user.password_hash != observed_hash:
        audit(db, "login_denied", request_id)
        db.commit()
        raise login_required("邮箱或密码错误")
    if user.role != role:
        audit(db, "login_role_denied", request_id, user.id)
        db.commit()
        raise HTTPException(403, "请使用与此账号类型对应的登录入口")

    if role == 'admin':
        verify_admin_login(db, user.id, otp, settings)

    return start_session(db, user, settings, request_id)


def start_session(db: Session, user: User, settings: Settings, request_id: str) -> Tokens:
    # Both login flows lock the account before replacing its sessions.
    if user.role == "user":
        revoke_sessions(db, user.id, reason="session_replaced")
        db.execute(delete(AppPresence).where(AppPresence.owner_user_id == user.id))
    login_session = AuthSession(
        id=uuid4(), owner_user_id=user.id,
        expires_at=utc_now() + timedelta(days=settings.auth_refresh_days),
    )
    tokens = issue_tokens(login_session, settings)
    db.add(login_session)
    audit(db, "login", request_id, user.id)
    db.commit()
    return tokens


def lock_by_refresh_token(db: Session, token: str, *, role: str) -> AuthSession:
    digest = digest_token(token)
    identity = db.execute(
        select(AuthSession.id, AuthSession.owner_user_id).where(AuthSession.refresh_digest == digest)
    ).one_or_none()
    if identity is None:
        raise login_required("登录已失效，请重新登录")
    session_id, user_id = identity
    user = lock_user(db, user_id)
    login_session = db.get(AuthSession, session_id, populate_existing=True, with_for_update=True)
    if (
        user is None or user.status != "active" or user.role != role or login_session is None
        or not compare_digest(login_session.refresh_digest, digest)
    ):
        raise login_required("登录已失效，请重新登录")
    if not valid_session(login_session, user_id):
        raise session_error(login_session)
    return login_session


def refresh(db: Session, token: str, settings: Settings, request_id: str,
            *, role: str) -> Tokens:
    login_session = lock_by_refresh_token(db, token, role=role)
    # Only an already valid mobile session can renew its inactivity deadline.
    if role == "user":
        login_session.expires_at = utc_now() + timedelta(days=settings.auth_refresh_days)
    tokens = issue_tokens(login_session, settings)
    audit(db, "refresh", request_id, login_session.owner_user_id)
    db.commit()
    return tokens


def logout(db: Session, token: str, request_id: str, *, role: str) -> None:
    login_session = lock_by_refresh_token(db, token, role=role)
    login_session.revoked_at = utc_now()
    audit(db, "logout", request_id, login_session.owner_user_id)
    db.commit()


def revoke_sessions(db: Session, user_id: UUID, *, reason: str | None = None) -> None:
    now = utc_now()
    statement = update(AuthSession).where(AuthSession.owner_user_id == user_id, AuthSession.revoked_at.is_(None))
    if reason == "session_replaced":
        statement = statement.where(AuthSession.expires_at > now)
    db.execute(statement.values(revoked_at=now, revoke_reason=reason))


def change_password(db: Session, principal: Principal, current: str, new: str, request_id: str) -> None:
    observed_hash = principal.user.password_hash
    if not password_matches(observed_hash, current):
        raise HTTPException(401, {"code": "current_password_invalid", "message": "当前密码错误"}, headers={"WWW-Authenticate": "Bearer"})
    new_hash = hash_password(new)
    user = lock_principal(db, principal)
    if user.password_hash != observed_hash:
        raise HTTPException(401, {"code": "current_password_invalid", "message": "当前密码错误"}, headers={"WWW-Authenticate": "Bearer"})
    replace_password(db, user, new_hash, "password_changed", request_id)


def replace_password(db: Session, user: User, new_hash: str, event: str, request_id: str) -> None:
    user.password_hash = new_hash
    revoke_sessions(db, user.id)
    audit(db, event, request_id, user.id)
    db.commit()


def own_profile(db: Session, owner_user_id: UUID) -> UserProfile | None:
    return db.get(UserProfile, owner_user_id)


def save_profile(db: Session, principal: Principal, values: dict) -> UserProfile:
    user = lock_principal(db, principal)
    row = db.get(UserProfile, user.id, with_for_update=True)
    if row is None:
        row = UserProfile(owner_user_id=user.id)
        db.add(row)
    for name, value in values.items():
        setattr(row, name, value)
    db.commit()
    return row
