"""Admin browser sessions with an HttpOnly, server-uptime-scoped cookie."""

from datetime import timedelta
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request, Response

from app.api.accounts import Db, login_as
from app.api.auth_schemas import Login
from app.core.responses import SuccessResponse
from app.core.security import encode_access, login_required, utc_now
from app.services.accounts import lock_by_refresh_token, logout

router = APIRouter(prefix="/admin/browser", tags=["Admin Browser"])
COOKIE = "fitplan_admin"
COOKIE_PATH = "/api/admin/browser"


def trusted_proxy(request: Request) -> bool:
    if request.client is None or request.client.host not in ("127.0.0.1", "::1"):
        raise HTTPException(403, "请从管理后台网页访问")
    protocol = "https" if request.headers.get("x-fitplan-admin-https") == "1" else request.url.scheme
    origin = request.headers.get("origin")
    if origin:
        source = urlsplit(origin)
        if source.scheme != protocol or source.netloc != request.headers.get("host"):
            raise HTTPException(403, "无效的管理后台来源")
    return protocol == "https"


def proof(request: Request) -> str:
    value = request.cookies.get(COOKIE, "")
    epoch, separator, token = value.partition(".")
    if not separator or epoch != request.app.state.browser_epoch or len(token) != 43:
        raise login_required()
    return token


@router.post("/login")
def browser_login(payload: Login, request: Request, response: Response, db: Db) -> SuccessResponse[dict]:
    secure = trusted_proxy(request)
    tokens = login_as(payload, request, response, db, "admin").data
    response.set_cookie(COOKIE, request.app.state.browser_epoch + "." + tokens.refresh_token,
                        path=COOKIE_PATH, secure=secure, httponly=True, samesite="strict")
    return SuccessResponse(data={"access_token": tokens.access_token})


@router.post("/restore")
def restore(request: Request, response: Response, db: Db) -> SuccessResponse[dict]:
    trusted_proxy(request)
    session = lock_by_refresh_token(db, proof(request), role="admin")
    settings = request.app.state.settings
    now = utc_now()
    access = encode_access(session.owner_user_id, session.id, now,
                           min(session.expires_at, now + timedelta(seconds=settings.auth_access_seconds)), settings)
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data={"access_token": access})


@router.post("/logout")
def browser_logout(request: Request, response: Response, db: Db) -> SuccessResponse[dict]:
    secure = trusted_proxy(request)
    try:
        logout(db, proof(request), request.state.request_id, role="admin")
    except HTTPException as error:
        if error.status_code != 401:
            raise
    response.delete_cookie(COOKIE, path=COOKIE_PATH, secure=secure, httponly=True, samesite="strict")
    return SuccessResponse(data={"status": "logged_out"})
