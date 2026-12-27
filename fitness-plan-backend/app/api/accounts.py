from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.auth_schemas import (
    Account, ChangePassword, EmailCode, Login, OperationStatus, Profile, ProfilePatch, Refresh, Register, RegistrationEmail, ResetPassword, Tokens,
)
from app.core.responses import SuccessResponse
from app.core.security import hash_password, login_required
from app.models import User
from app.services import accounts, email_policy, registration

router = APIRouter()
bearer = HTTPBearer(auto_error=False)


def database(request: Request):
    with Session(request.app.state.engine, expire_on_commit=False) as db:
        yield db


Db = Annotated[Session, Depends(database, scope="function")]
Bearer = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]


def current_principal(request: Request, db: Db, credentials: Bearer) -> accounts.Principal:
    if credentials is None:
        raise login_required()
    principal = accounts.authenticate(db, credentials.credentials, request.app.state.settings)
    request.state.user_id = principal.user.id
    return principal


Authenticated = Annotated[accounts.Principal, Depends(current_principal)]


def mobile_user(principal: Authenticated) -> accounts.Principal:
    if principal.user.role != "user":
        raise HTTPException(403, "请使用 App 用户账号")
    return principal


Current = Annotated[accounts.Principal, Depends(mobile_user)]


def administrator(request: Request, db: Db, principal: Authenticated) -> accounts.Principal:
    if principal.user.role != "admin":
        accounts.audit(db, "admin_denied", request.state.request_id, principal.user.id)
        db.commit()
        raise HTTPException(403, "需要管理员权限")
    return principal


Admin = Annotated[accounts.Principal, Depends(administrator)]


def limit_attempts(request: Request, db: Db, scope: str, limit: int) -> None:
    source = request.client.host if request.client else "unknown"
    accounts.throttle(db, scope, source, limit)


@router.post("/auth/register/code", tags=["Auth"], status_code=202)
def send_registration_code(payload: RegistrationEmail, request: Request, db: Db) -> SuccessResponse[OperationStatus]:
    settings = request.app.state.settings
    limit_attempts(request, db, "register_code", settings.auth_attempt_limit)
    email_policy.require_allowed(db, payload.email)
    registration.issue(db, payload.email, settings)
    return SuccessResponse(data=OperationStatus(status="registration_code_requested"))


@router.post("/auth/register", tags=["Auth"], status_code=202)
def register(payload: Register, request: Request, db: Db) -> SuccessResponse[OperationStatus]:
    limit_attempts(request, db, "register", request.app.state.settings.auth_attempt_limit)
    email_policy.require_allowed(db, payload.email)
    registration.consume(db, payload.email, payload.code.get_secret_value(), request.app.state.settings)
    accounts.register(db, payload.email, payload.password.get_secret_value(), request.state.request_id)
    return SuccessResponse(data=OperationStatus(status="registration_received"))


def login_as(payload: Login, request: Request, response: Response, db: Session, role: str) -> SuccessResponse[Tokens]:
    settings = request.app.state.settings
    scope = "admin_login" if role == "admin" else "login"
    limit_attempts(request, db, scope, settings.auth_attempt_limit)
    result = accounts.login(
        db, payload.email, payload.password.get_secret_value(), settings, request.state.request_id, role=role,
        otp=payload.otp.get_secret_value() if payload.otp else None,
    )
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=result)


def refresh_as(payload: Refresh, request: Request, response: Response,
               db: Session, role: str) -> SuccessResponse[Tokens]:
    result = accounts.refresh(
        db, payload.refresh_token.get_secret_value(), request.app.state.settings,
        request.state.request_id, role=role,
    )
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=result)


@router.post("/auth/login/code", tags=["Auth"], status_code=202)
def send_login_code(payload: RegistrationEmail, request: Request, db: Db) -> SuccessResponse[OperationStatus]:
    settings = request.app.state.settings
    limit_attempts(request, db, "login_code_request", settings.auth_attempt_limit)
    policy = email_policy.lock_email(db, payload.email)
    user = accounts.account_by_email(db, payload.email)
    if policy.blocked_at is None and user and user.role == "user" and user.status == "active" and user.password_hash:
        registration.issue(db, payload.email, settings, "login")
    else:
        db.commit()
    return SuccessResponse(data=OperationStatus(status="login_code_requested"))


@router.post("/auth/login/verify", tags=["Auth"])
def login_email_code(payload: EmailCode, request: Request, db: Db) -> SuccessResponse[Tokens]:
    settings = request.app.state.settings
    limit_attempts(request, db, "login_code_verify", settings.auth_attempt_limit)
    policy = email_policy.lock_email(db, payload.email)
    if policy.blocked_at is not None:
        raise login_required("邮箱或验证码错误")
    registration.consume(db, payload.email, payload.code.get_secret_value(), settings, "login")
    found = accounts.account_by_email(db, payload.email)
    user = accounts.lock_user(db, found.id) if found else None
    if not user or user.role != "user" or user.status != "active" or not user.password_hash:
        db.rollback()
        raise login_required("邮箱或验证码错误")
    return SuccessResponse(data=accounts.start_session(db, user, settings, request.state.request_id))


@router.post("/auth/password-reset/code", tags=["Auth"], status_code=202)
def send_password_reset_code(payload: RegistrationEmail, request: Request, db: Db) -> SuccessResponse[OperationStatus]:
    settings = request.app.state.settings
    limit_attempts(request, db, "password_reset_request", settings.auth_attempt_limit)
    policy = email_policy.lock_email(db, payload.email)
    user = accounts.account_by_email(db, payload.email)
    if policy.blocked_at is None and user and user.role == "user" and user.status == "active" and user.password_hash:
        try:
            registration.issue(db, payload.email, settings, "password_reset", subject=str(user.id))
        except HTTPException as exc:
            # Keep repeat requests indistinguishable from requests for unknown addresses.
            if exc.status_code != 429:
                raise
    else:
        db.rollback()
    return SuccessResponse(data=OperationStatus(status="reset_code_requested"))


@router.post("/auth/password-reset", tags=["Auth"])
def reset_password(payload: ResetPassword, request: Request, db: Db) -> SuccessResponse[OperationStatus]:
    settings = request.app.state.settings
    limit_attempts(request, db, "password_reset_verify", settings.auth_attempt_limit)
    policy = email_policy.lock_email(db, payload.email)
    found = accounts.account_by_email(db, payload.email)
    user = accounts.lock_user(db, found.id) if found and policy.blocked_at is None else None
    if not user or user.role != "user" or user.status != "active" or not user.password_hash:
        raise HTTPException(400, {"code": "invalid_registration_code", "message": "验证码无效或已过期，请重新获取"})
    registration.consume(db, payload.email, payload.code.get_secret_value(), settings, "password_reset", subject=str(user.id))
    accounts.replace_password(db, user, hash_password(payload.new_password.get_secret_value()),
                              "password_reset", request.state.request_id)
    return SuccessResponse(data=OperationStatus(status="password_changed"))


@router.post("/auth/login", tags=["Auth"])
def login(payload: Login, request: Request, response: Response, db: Db) -> SuccessResponse[Tokens]:
    return login_as(payload, request, response, db, "user")


@router.post("/auth/refresh", tags=["Auth"])
def refresh(payload: Refresh, request: Request, response: Response, db: Db) -> SuccessResponse[Tokens]:
    return refresh_as(payload, request, response, db, "user")


@router.post("/auth/logout", tags=["Auth"])
def logout(payload: Refresh, request: Request, db: Db) -> SuccessResponse[OperationStatus]:
    accounts.logout(db, payload.refresh_token.get_secret_value(), request.state.request_id, role="user")
    return SuccessResponse(data=OperationStatus(status="logged_out"))


@router.post("/admin/auth/login", tags=["Admin Auth"])
def admin_login(payload: Login, request: Request, response: Response, db: Db) -> SuccessResponse[Tokens]:
    return login_as(payload, request, response, db, "admin")


@router.post("/admin/auth/refresh", tags=["Admin Auth"])
def admin_refresh(payload: Refresh, request: Request, response: Response, db: Db) -> SuccessResponse[Tokens]:
    return refresh_as(payload, request, response, db, "admin")


@router.post("/admin/auth/logout", tags=["Admin Auth"])
def admin_logout(payload: Refresh, request: Request, db: Db) -> SuccessResponse[OperationStatus]:
    accounts.logout(db, payload.refresh_token.get_secret_value(), request.state.request_id, role="admin")
    return SuccessResponse(data=OperationStatus(status="logged_out"))


@router.get("/admin/auth/me", tags=["Admin Auth"])
def admin_me(principal: Admin, response: Response) -> SuccessResponse[Account]:
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=Account.model_validate(principal.user))


@router.post("/auth/change-password", tags=["Auth"])
def change_password(payload: ChangePassword, request: Request, db: Db, principal: Current) -> SuccessResponse[OperationStatus]:
    accounts.change_password(
        db, principal, payload.current_password.get_secret_value(), payload.new_password.get_secret_value(),
        request.state.request_id,
    )
    return SuccessResponse(data=OperationStatus(status="password_changed"))


@router.get("/users/me", tags=["Users"])
def me(principal: Current, response: Response) -> SuccessResponse[Account]:
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=Account.model_validate(principal.user))


@router.get("/users/me/profile", tags=["Users"])
def profile(db: Db, principal: Current, response: Response) -> SuccessResponse[Profile]:
    row = accounts.own_profile(db, principal.user.id)
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=Profile.model_validate(row) if row else Profile())


@router.patch("/users/me/profile", tags=["Users"])
def update_profile(payload: ProfilePatch, db: Db, principal: Current, response: Response) -> SuccessResponse[Profile]:
    row = accounts.save_profile(db, principal, payload.model_dump(exclude_unset=True))
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=Profile.model_validate(row))


@router.get("/admin/users", tags=["Admin"])
def list_users(
    request: Request, response: Response, db: Db, principal: Admin,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
) -> SuccessResponse[list[Account]]:
    result = db.scalars(select(User).order_by(User.created_at, User.id).offset(offset).limit(limit))
    users = [
        Account.model_validate(row).model_copy(update={"email": accounts.masked_email(row.email)})
        for row in result
    ]
    accounts.audit(db, "admin_users_listed", request.state.request_id, principal.user.id)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=users)
