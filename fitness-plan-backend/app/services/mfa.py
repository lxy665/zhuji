"""Encrypted administrator TOTP and replay prevention."""

from base64 import b32decode, b32encode, urlsafe_b64encode
from hmac import compare_digest, digest
from secrets import token_bytes
from time import time

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import signing_key
from app.models import AdminFactor


def new_secret() -> str:
    return b32encode(token_bytes(20)).decode()


def cipher(settings: Settings) -> Fernet:
    key = digest(signing_key(settings).encode(), b"fitplan.admin.totp.encryption.v1", "sha256")
    return Fernet(urlsafe_b64encode(key))


def use_code(factor: AdminFactor, code: str | None, settings: Settings) -> None:
    if not code:
        raise HTTPException(401, {"code": "mfa_required", "message": "请填写身份验证器验证码"})
    try:
        secret = b32decode(cipher(settings).decrypt(factor.secret.encode()))
    except InvalidToken:
        raise HTTPException(503, {"code": "mfa_unavailable", "message": "管理员双重验证不可用"}) from None
    now = int(time()) // 30
    for step in (now, now - 1, now + 1):
        raw = digest(secret, step.to_bytes(8, "big"), "sha1")
        offset = raw[-1] & 15
        value = int.from_bytes(raw[offset:offset+4], "big") & 0x7fffffff
        if step > (factor.last_step or 0) and compare_digest(code, f"{value % 1000000:06d}"):
            factor.last_step = step
            return
    raise HTTPException(401, {"code": "mfa_invalid", "message": "验证码无效或已用过，请等待下一个验证码"})


def verify_admin_login(db: Session, user_id, code: str | None, settings: Settings) -> None:
    factor = db.get(AdminFactor, user_id, with_for_update=True)
    if factor and factor.enabled:
        use_code(factor, code, settings)
