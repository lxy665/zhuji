from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BeforeValidator, BaseModel, ConfigDict, EmailStr, Field, SecretStr
from pydantic_core import PydanticCustomError

from app.core.security import MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, password_policy_error


def validate_password_length(value: object) -> object:
    if isinstance(value, str) and not MIN_PASSWORD_LENGTH <= len(value) <= MAX_PASSWORD_LENGTH:
        message = f"密码须为 {MIN_PASSWORD_LENGTH}–{MAX_PASSWORD_LENGTH} 个字符"
        raise PydanticCustomError("new_password_policy", message)
    return value


def validate_new_password(value: SecretStr) -> SecretStr:
    if message := password_policy_error(value.get_secret_value()):
        raise PydanticCustomError("new_password_policy", message)
    return value


Password = Annotated[SecretStr, Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH),
                     BeforeValidator(validate_password_length), AfterValidator(validate_new_password)]
# Keep legacy passwords usable for re-authentication and password replacement.
CurrentPassword = Annotated[SecretStr, Field(min_length=1, max_length=128)]
LoginPassword = Annotated[SecretStr, Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH),
                          BeforeValidator(validate_password_length)]
Metric = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=3)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RegistrationEmail(Input):
    email: EmailStr


class EmailCode(RegistrationEmail):
    code: Annotated[SecretStr, Field(min_length=6, max_length=6)]


class Register(EmailCode):
    password: Password


class ResetPassword(EmailCode):
    new_password: Password


class Login(Input):
    email: EmailStr
    password: LoginPassword
    otp: Annotated[SecretStr, Field(min_length=6, max_length=6)] | None = None


class Refresh(Input):
    refresh_token: Annotated[SecretStr, Field(min_length=43, max_length=128)]


class ChangePassword(Input):
    current_password: CurrentPassword
    new_password: Password


class Account(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: str
    role: Literal["user", "admin"]
    status: Literal["active", "disabled", "archived"]


class ProfilePatch(Input):
    weight_kg: Metric | None = None
    height_cm: Metric | None = None
    age: Annotated[int, Field(ge=1, le=150)] | None = None
    gender: Literal["male", "female", "other"] | None = None


class Profile(ProfilePatch):
    model_config = ConfigDict(from_attributes=True)


class Tokens(BaseModel):
    access_token: str
    refresh_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int


class OperationStatus(BaseModel):
    status: Literal["registration_received", "registration_code_requested", "login_code_requested", "reset_code_requested", "logged_out", "password_changed"]
