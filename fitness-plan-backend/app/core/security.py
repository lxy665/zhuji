"""Password and token primitives for account sessions."""

from datetime import UTC, datetime
from functools import lru_cache
from hashlib import sha256
from secrets import token_urlsafe
from string import punctuation
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError, VerificationError
from fastapi import HTTPException

from app.core.config import Settings

ISSUER = "fitplan-backend"
AUDIENCE = "fitplan-api"
ALGORITHM = "HS256"
PASSWORDS = PasswordHasher()
MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 128


def password_policy_error(password: str) -> str | None:
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        return f"密码须为 {MIN_PASSWORD_LENGTH}–{MAX_PASSWORD_LENGTH} 个字符"
    categories = (
        any("A" <= char <= "Z" for char in password),
        any("a" <= char <= "z" for char in password),
        any("0" <= char <= "9" for char in password),
        any(char in punctuation for char in password),
    )
    if sum(categories) < 3:
        return "密码至少包含大写字母、小写字母、数字和符号中的三类"
    return None


def utc_now() -> datetime:
    """MySQL datetimes are naive UTC."""
    return datetime.now(UTC).replace(tzinfo=None)


def hash_password(password: str) -> str:
    return PASSWORDS.hash(password)


@lru_cache(maxsize=1)
def dummy_hash() -> str:
    return hash_password(token_urlsafe(32))


def password_matches(stored: str | None, password: str) -> bool:
    try:
        return PASSWORDS.verify(stored or dummy_hash(), password) and stored is not None
    except (InvalidHashError, VerifyMismatchError, VerificationError):
        return False


def digest_token(token: str) -> bytes:
    return sha256(token.encode("utf-8")).digest()


def login_required(message: str = "请先登录") -> HTTPException:
    return HTTPException(401, message, headers={"WWW-Authenticate": "Bearer"})


def signing_key(settings: Settings) -> str:
    value = settings.auth_jwt_secret.get_secret_value()
    if len(value.encode("utf-8")) < 32:
        raise HTTPException(503, {"code": "authentication_unavailable", "message": "登录服务暂不可用，请稍后重试"})
    return value


def encode_access(user_id: UUID, session_id: UUID, issued: datetime, expires: datetime,
                  settings: Settings) -> str:
    claims = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "sub": str(user_id),
        "sid": str(session_id),
        "jti": token_urlsafe(16),
        "iat": issued.replace(tzinfo=UTC),
        "exp": expires.replace(tzinfo=UTC),
        "token_use": "access",
    }
    return jwt.encode(claims, signing_key(settings), algorithm=ALGORITHM)


def decode_access(token: str, settings: Settings) -> tuple[UUID, UUID]:
    if len(token) > 2048:
        raise login_required()
    try:
        claims = jwt.decode(
            token, signing_key(settings), algorithms=[ALGORITHM], issuer=ISSUER, audience=AUDIENCE,
            options={"require": ["iss", "aud", "sub", "sid", "iat", "exp", "token_use"]},
        )
        if claims["token_use"] != "access":
            raise login_required()
        return UUID(claims["sub"]), UUID(claims["sid"])
    except (jwt.InvalidTokenError, ValueError, TypeError, AttributeError):
        raise login_required() from None
