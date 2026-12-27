from typing import Annotated

from fastapi import APIRouter, Query, Response

from app.api.accounts import Current, Db
from app.api.sync_schemas import Mutation, MutationResult, Page
from app.core.responses import SuccessResponse
from app.services.sync import changes, mutate

router = APIRouter(prefix="/sync", tags=["Training sync"])


@router.get("/changes")
def pull(db: Db, principal: Current, response: Response,
         cursor: Annotated[int, Query(ge=0, le=9_007_199_254_740_991)] = 0,
         limit: Annotated[int, Query(ge=1, le=200)] = 50) -> SuccessResponse[Page]:
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=changes(db, principal.user.id, cursor, limit))


@router.post("/mutations", responses={409: {"model": SuccessResponse[MutationResult]}})
def push(db: Db, principal: Current, response: Response,
         payload: Mutation) -> SuccessResponse[MutationResult]:
    result = mutate(db, principal, payload)
    if result.outcome == "conflict":
        response.status_code = 409
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data=result)
