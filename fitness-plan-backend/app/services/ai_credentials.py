"""Server-managed DeepSeek credentials, separate from account MFA secrets."""

from base64 import urlsafe_b64encode
from hmac import digest

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import Settings
from app.core.security import signing_key
from app.models import AIProviderSecret

DEEPSEEK = "deepseek"


def key_cipher(settings: Settings) -> Fernet:
    key = digest(signing_key(settings).encode(), b"fitplan.ai.deepseek.encryption.v1", "sha256")
    return Fernet(urlsafe_b64encode(key))


def deepseek_key(settings: Settings, record: AIProviderSecret | None) -> str:
    if record is None:
        return settings.ai_api_key.get_secret_value()
    try:
        return key_cipher(settings).decrypt(record.ciphertext.encode("ascii")).decode("ascii")
    except (InvalidToken, UnicodeError):
        return ""
