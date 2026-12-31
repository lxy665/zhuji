from contextlib import asynccontextmanager
import re
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.concurrency import run_in_threadpool

from app.services.api_metrics import record_api_hour
from app.services.operations import record_operation

from app.api.accounts import router as accounts_router
from app.api.browser_auth import router as browser_router
from app.api.admin import router as admin_router
from app.api.sync import router as sync_router
from app.api.product import router as product_router
from app.api.insights import router as insights_router
from app.api.operator import router as operator_router
from app.api.operations import router as operations_router
from app.api.goals import router as goals_router
from app.api.replan import router as replan_router
from app.api.plan_shares import router as plan_shares_router
from app.api.planning import router as planning_router
from app.api.energy import router as energy_router
from app.api.challenges import admin_router as admin_challenges_router, router as challenges_router
from app.api.display_profile import router as display_profile_router
from app.api.system import router
from app.core.config import Settings
from app.core.database import build_engine
from app.core.logging import configure_logging, logger
from app.core.responses import ErrorBody, ErrorResponse


ERROR_MESSAGES = {
    400: "请求内容不正确，请检查后重试",
    401: "请先登录或重新登录",
    403: "没有权限执行此操作",
    404: "找不到请求的内容",
    405: "此接口不支持该操作",
    409: "数据已发生变化，请刷新后重试",
    413: "提交的内容过大",
    422: "输入格式不正确，请检查后重试",
    429: "操作太频繁，请稍后重试",
    500: "服务器处理失败，请稍后重试",
    502: "上游服务暂不可用，请稍后重试",
    503: "服务暂不可用，请稍后重试",
}


def localized_error(status: int, message: object) -> str:
    if isinstance(message, str) and re.search(r"[\u4e00-\u9fff]", message):
        return message
    return ERROR_MESSAGES.get(status, "操作失败，请稍后重试")


def validation_message(exc: RequestValidationError) -> str:
    auth_fields = {
        "email": "邮箱",
        "password": "密码",
        "new_password": "新密码",
        "current_password": "当前密码",
        "code": "邮箱验证码",
        "otp": "身份验证器验证码",
    }
    for error in exc.errors():
        field = next((part for part in reversed(error["loc"]) if part in auth_fields), None)
        if not field:
            continue
        label = auth_fields[field]
        kind = error["type"]
        if kind == "missing":
            return f"请输入{label}"
        if kind == "new_password_policy":
            return error["msg"]
        if field in ("code", "otp"):
            return f"请输入 6 位{label}"
        context = error.get("ctx") or {}
        if field != "email" and kind == "string_too_short":
            return f"{label}至少需要 {context.get('min_length', 1)} 个字符"
        if field != "email" and kind == "string_too_long":
            return f"{label}最多可输入 {context.get('max_length', 128)} 个字符"
        return f"{label}格式不正确，请检查后重试"
    return ERROR_MESSAGES[422]


def error_response(
    request: Request, status: int, code: str, message: str, headers: dict[str, str] | None = None
) -> JSONResponse:
    request.state.error_code = code
    payload = ErrorResponse(
        error=ErrorBody(code=code, message=localized_error(status, message), request_id=request.state.request_id)
    )
    return JSONResponse(payload.model_dump(), status_code=status, headers=headers)


def create_app(settings: Settings | None = None) -> FastAPI:
    if settings is None:
        settings = Settings()

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        configure_logging(settings.log_level)
        application.state.engine = build_engine(settings)
        application.state.browser_epoch = uuid4().hex
        logger.info("application_started")
        try:
            yield
        finally:
            application.state.engine.dispose()
            logger.info("application_stopped")

    application = FastAPI(title="铸己后端", version=settings.app_version, lifespan=lifespan)
    application.state.settings = settings
    from app.api.releases import router as release_router
    application.include_router(release_router)
    application.include_router(router)
    application.include_router(accounts_router)
    application.include_router(browser_router)
    application.include_router(admin_router)
    application.include_router(sync_router)
    application.include_router(product_router)
    application.include_router(insights_router)
    application.include_router(operator_router)
    application.include_router(operations_router)
    application.include_router(goals_router)
    application.include_router(planning_router)
    application.include_router(replan_router)
    application.include_router(plan_shares_router)
    application.include_router(energy_router)
    application.include_router(challenges_router)
    application.include_router(admin_challenges_router)
    application.include_router(display_profile_router)

    @application.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        codes = {
            401: "unauthorized", 403: "forbidden", 404: "not_found",
            405: "method_not_allowed", 409: "conflict", 429: "rate_limited",
            503: "database_unavailable",
        }
        if (
            isinstance(exc.detail, dict)
            and isinstance(exc.detail.get("code"), str)
            and isinstance(exc.detail.get("message"), str)
        ):
            return error_response(
                request, exc.status_code, exc.detail["code"], exc.detail["message"], exc.headers
            )
        detail = localized_error(exc.status_code, exc.detail)
        return error_response(
            request, exc.status_code, codes.get(exc.status_code, "http_error"), detail, exc.headers
        )

    @application.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return error_response(request, 422, "invalid_request", validation_message(exc))

    @application.middleware("http")
    async def record_request(request: Request, call_next):
        request.state.request_id = uuid4().hex
        started = perf_counter()
        try:
            response = await call_next(request)
        except Exception as exc:
            logger.error(
                "unhandled_request_error",
                extra={"request_id": request.state.request_id, "error_type": type(exc).__name__},
            )
            response = error_response(request, 500, "internal_error", ERROR_MESSAGES[500])
        elapsed = round((perf_counter() - started) * 1000)
        route_path = getattr(request.scope.get("route"), "path", "")
        if route_path.startswith(("/auth/", "/sync/", "/app/", "/users/", "/planning/", "/plan-shares/", "/challenges")) and route_path != "/app/presence":
            await run_in_threadpool(record_api_hour, application.state.engine, response.status_code, elapsed)
        if request.url.path.startswith(("/admin/", "/auth/", "/sync/", "/app/ai", "/app/energy/", "/planning/", "/challenges")):
            response.headers["Cache-Control"] = "no-store"
        await run_in_threadpool(record_operation, application.state.engine, request, route_path, response.status_code, elapsed)
        response.headers["X-Request-ID"] = request.state.request_id
        logger.info(
            "request_completed",
            extra={
                "request_id": request.state.request_id,
                "method": request.method,
                "path": route_path or "unmatched",
                "status_code": response.status_code,
                "duration_ms": round((perf_counter() - started) * 1000, 2),
            },
        )
        return response

    return application


app = create_app()
