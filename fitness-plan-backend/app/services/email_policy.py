"""Coordinate account changes for an email and retain blocked addresses."""

from fastapi import HTTPException
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from app.core.security import digest_token
from app.models import EmailPolicy


def lock_email(db: Session, email: str) -> EmailPolicy:
    key = digest_token(email.casefold())
    entry = insert(EmailPolicy).values(email_digest=key)
    db.execute(entry.on_duplicate_key_update(email_digest=entry.inserted.email_digest))
    return db.get_one(EmailPolicy, key, with_for_update=True)


def require_allowed(db: Session, email: str) -> None:
    if lock_email(db, email).blocked_at is not None:
        raise HTTPException(403, {"code": "email_blocked", "message": "该邮箱已被停用，无法注册"})
