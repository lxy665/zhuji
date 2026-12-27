from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response

from app.api.accounts import Admin, Db
from app.api.admin_schemas import AccountDetail, AccountRow, AccountStatus, Page, TrainingDetail, TrainingRow, TrainingStatus
from app.core.responses import SuccessResponse
from app.services import accounts, admin_reads

router = APIRouter(prefix="/admin", tags=["Admin"])
PageNumber = Annotated[int, Query(ge=1, le=10_000)]
PageSize = Annotated[int, Query(ge=1, le=100)]


def record_read(db: Db, principal: Admin, request: Request, response: Response, event: str) -> None:
    accounts.audit(db, event, request.state.request_id, principal.user.id)
    db.commit()
    response.headers["Cache-Control"] = "no-store"


@router.get("/users/search")
def users(db: Db, principal: Admin, request: Request, response: Response,
          page: PageNumber = 1, page_size: PageSize = 20,
          q: Annotated[str, Query(max_length=254)] = "",
          role: Literal["user", "admin"] | None = None, status: AccountStatus | None = None,
          sort: Literal["recent", "oldest", "email"] = "recent") -> SuccessResponse[Page[AccountRow]]:
    result = admin_reads.account_page(db, page, page_size, q, role, status, sort)
    record_read(db, principal, request, response, "admin_users_searched")
    return SuccessResponse(data=result)


@router.get("/users/{user_id}")
def user_detail(user_id: UUID, db: Db, principal: Admin, request: Request,
                response: Response) -> SuccessResponse[AccountDetail]:
    result = admin_reads.account_detail(db, user_id)
    if result is None:
        raise HTTPException(404, "找不到该账号")
    record_read(db, principal, request, response, "admin_user_viewed")
    return SuccessResponse(data=result)


@router.get("/training")
def training(db: Db, principal: Admin, request: Request, response: Response,
             page: PageNumber = 1, page_size: PageSize = 20, owner_id: UUID | None = None,
             status: TrainingStatus | None = None, start: date | None = None, end: date | None = None,
             sort: Literal["recent", "oldest"] = "recent") -> SuccessResponse[Page[TrainingRow]]:
    if start and end and start > end:
        raise HTTPException(422, "训练日期范围不正确")
    result = admin_reads.training_page(db, page, page_size, owner_id, status, start, end, sort)
    record_read(db, principal, request, response, "admin_training_listed")
    return SuccessResponse(data=result)


@router.get("/training/{event_id}")
def training_detail(event_id: UUID, db: Db, principal: Admin, request: Request,
                    response: Response) -> SuccessResponse[TrainingDetail]:
    result = admin_reads.training_detail(db, event_id)
    if result is None:
        raise HTTPException(404, "找不到该训练记录")
    record_read(db, principal, request, response, "admin_training_viewed")
    return SuccessResponse(data=result)
