from typing import Literal

from pydantic import BaseModel

class SuccessResponse[T](BaseModel):
    data: T


class ErrorBody(BaseModel):
    code: str
    message: str
    request_id: str


class ErrorResponse(BaseModel):
    error: ErrorBody


class Health(BaseModel):
    status: Literal["ok"] = "ok"


class Readiness(BaseModel):
    status: Literal["ready"] = "ready"
    database: Literal["ok"] = "ok"


class Version(BaseModel):
    version: str
    environment: str
