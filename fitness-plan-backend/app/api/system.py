from fastapi import APIRouter, HTTPException, Request
from sqlalchemy.exc import SQLAlchemyError

from app.core.database import check_database
from app.core.logging import logger
from app.core.responses import ErrorResponse, Health, Readiness, SuccessResponse, Version

router = APIRouter(tags=["System"])


@router.get("/health")
def health() -> SuccessResponse[Health]:
    return SuccessResponse(data=Health())


@router.get("/ready", responses={503: {"model": ErrorResponse}})
def ready(request: Request) -> SuccessResponse[Readiness]:
    try:
        check_database(request.app.state.engine)
    except SQLAlchemyError as exc:
        logger.warning(
            "database_unavailable",
            extra={"request_id": request.state.request_id, "error_type": type(exc).__name__},
        )
        raise HTTPException(status_code=503, detail="数据库暂不可用，请稍后重试") from exc
    return SuccessResponse(data=Readiness())


@router.get("/version")
def version(request: Request) -> SuccessResponse[Version]:
    settings = request.app.state.settings
    return SuccessResponse(
        data=Version(version=settings.app_version, environment=settings.app_env)
    )
