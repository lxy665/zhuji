"""Issue and consume purpose-bound email codes."""

from datetime import timedelta
from email.message import EmailMessage
from hmac import compare_digest, digest
from typing import Literal
from secrets import randbelow
from smtplib import SMTPException, SMTP_SSL
from ssl import create_default_context

from fastapi import HTTPException
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import signing_key, utc_now
from app.models import RegistrationCode

Purpose = Literal["registration", "login", "password_reset"]

CODE_LIFETIME = timedelta(minutes=10)
RESEND_INTERVAL = timedelta(seconds=60)
MAX_ATTEMPTS = 5


def deliver(settings: Settings, recipient: str, code: str, purpose: Purpose = 'registration') -> None:
    action = {"registration": "注册", "login": "登录", "password_reset": "重置密码"}[purpose]
    message = EmailMessage()
    message["Subject"] = f"铸己 App {action}验证码"
    message["From"] = settings.smtp_username
    message["To"] = recipient
    message.set_content(f"你的铸己{action}验证码是 {code}，10 分钟内有效。请勿向他人提供验证码。")
    with SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=7, context=create_default_context()) as client:
        client.login(settings.smtp_username, settings.smtp_password.get_secret_value())
        client.send_message(message)


def keyed_digest(settings: Settings, purpose: str, email: str, code: str = "",
                 channel: Purpose = "registration") -> bytes:
    return digest(signing_key(settings).encode(), f"{channel}:{purpose}:{email}:{code}".encode(), "sha256")


def issue(db: Session, email: str, settings: Settings, channel: Purpose = 'registration',
          *, subject: str = "") -> None:
    if not settings.smtp_username or not settings.smtp_password.get_secret_value():
        raise HTTPException(503, {"code": "email_unavailable", "message": "邮件服务尚未配置"})
    normalized = email.casefold()
    key = keyed_digest(settings, "address", normalized, channel=channel)
    code = f"{randbelow(1_000_000):06d}"
    now = utc_now()
    code_digest = keyed_digest(settings, "code" + subject, normalized, code, channel)
    statement = insert(RegistrationCode).values(
        email_key=key, code_digest=code_digest, sent_at=now - RESEND_INTERVAL, attempts=0,
    )
    db.execute(statement.on_duplicate_key_update(email_key=statement.inserted.email_key))
    entry = db.get_one(RegistrationCode, key, with_for_update=True)
    if now - entry.sent_at < RESEND_INTERVAL:
        db.rollback()
        raise HTTPException(429, {"code": "registration_cooldown", "message": "请等待 60 秒后重新发送"})
    entry.code_digest = code_digest
    entry.sent_at = now
    entry.attempts = 0
    entry.consumed_at = None
    try:
        deliver(settings, email, code, channel)
    except (OSError, SMTPException, ValueError):
        db.rollback()
        raise HTTPException(503, {"code": "email_delivery_failed", "message": "暂时无法发送验证码，请稍后重试"}) from None
    db.commit()


def consume(db: Session, email: str, code: str, settings: Settings, channel: Purpose = 'registration',
            *, subject: str = "") -> None:
    normalized = email.casefold()
    key = keyed_digest(settings, "address", normalized, channel=channel)
    entry = db.get(RegistrationCode, key, with_for_update=True)
    now = utc_now()
    if (
        entry is not None
        and entry.consumed_at is None
        and now - entry.sent_at < CODE_LIFETIME
        and entry.attempts < MAX_ATTEMPTS
    ):
        if compare_digest(entry.code_digest, keyed_digest(settings, "code" + subject, normalized, code, channel)):
            entry.consumed_at = now
            return
        entry.attempts += 1
        db.commit()
    raise HTTPException(400, {"code": "invalid_registration_code", "message": "验证码无效或已过期，请重新获取"})
