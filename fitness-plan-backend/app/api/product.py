"""Account workspace, foreground presence and authenticated product events."""

import json
from datetime import UTC, timedelta
from time import perf_counter
from typing import Annotated, Literal
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request as UpstreamRequest, build_opener
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.mysql import insert

from app.api.accounts import Admin, Bearer, Current, Db, limit_attempts
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import AIProviderSecret, AppPresence, Goal, PlanEvent, ProductEvent, WorkspaceSection
from app.services.accounts import authenticate, lock_principal, throttle
from app.services.ai_credentials import DEEPSEEK, deepseek_key

router = APIRouter(tags=["Product"])
Section = Literal["templates", "library", "settings", "suggestions", "chat", "planning", "localReplans"]
EventName = Literal[
    "app_open", "calendar_open", "workout_open", "workout_saved", "plan_open", "plan_created",
    "library_open", "library_changed", "report_open", "ai_open", "ai_generate",
    "ai_suggested", "ai_accepted", "ai_ignored", "ai_applied", "ai_executed", "sync_ok", "sync_failed",
    "sync_conflict", "adjustment_started",
]
Version = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9.+-]{1,24}$")]
EventTag = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.:-]{1,100}$")]


class StrictInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SectionUpdate(StrictInput):
    expected_revision: Annotated[int, Field(ge=0, lt=2_147_483_647)]
    payload: list[dict] | dict


class Presence(StrictInput):
    connection_id: UUID
    foreground: bool


class AnalyticsInput(StrictInput):
    id: UUID
    name: EventName
    app_version: Version
    subject: EventTag | None = None
    occurred_at: AwareDatetime | None = None
    category: Literal["manual", "auto", "reschedule", "movement", "volume", "weight", "other", "uploaded", "downloaded", "manual_adjustment", "scheduled_review", "recent_training"] | None = None


class AiRequest(StrictInput):
    app_version: Version
    messages: Annotated[list[dict], Field(min_length=1, max_length=80)]
    tools: Annotated[list[dict], Field(max_length=20)] | None = None
    tool_choice: Literal["none", "auto", "required"] | None = None
    response_format: dict | None = None
    max_tokens: Annotated[int, Field(ge=64, le=4096)] | None = None


def section_data(row: WorkspaceSection) -> dict:
    return {"revision": row.revision, "payload": row.payload}


def verify_payload(kind: Section, payload: list[dict] | dict) -> None:
    if len(json.dumps(payload, ensure_ascii=False).encode()) > 1_000_000:
        raise HTTPException(413, "此分类的数据过大，请减少内容后重试")
    if kind == "settings":
        if not isinstance(payload, dict):
            raise HTTPException(422, "设置内容格式不正确")
        ai = payload.get("ai", {})
        if not isinstance(ai, dict) or set(ai) - {"enabled", "autoSuggest", "lastAutoAt", "apiKey", "baseUrl", "model"} or any(ai.get(key) for key in ("apiKey", "baseUrl", "model")):
            raise HTTPException(422, "AI 设置内容格式不正确")
    elif not isinstance(payload, list):
        raise HTTPException(422, "同步内容格式不正确")


@router.get("/sync/workspace")
def workspace(principal: Current, db: Db, response: Response) -> SuccessResponse[dict]:
    response.headers["Cache-Control"] = "no-store"
    rows = db.scalars(select(WorkspaceSection).where(WorkspaceSection.owner_user_id == principal.user.id))
    return SuccessResponse(data={row.kind: section_data(row) for row in rows})


@router.post("/sync/workspace/{kind}")
def save_workspace(kind: Section, update: SectionUpdate, principal: Current, db: Db,
                   response: Response) -> SuccessResponse[dict]:
    verify_payload(kind, update.payload)
    owner = lock_principal(db, principal)
    row = db.get(WorkspaceSection, (owner.id, kind), with_for_update=True)
    current = row.revision if row else 0
    response.headers["Cache-Control"] = "no-store"
    if current != update.expected_revision:
        response.status_code = 409
        return SuccessResponse(data={"outcome": "conflict", **(section_data(row) if row else {"revision": 0, "payload": {} if kind == "settings" else []})})
    if kind == "planning":
        from app.api.planning import Guided
        from pydantic import TypeAdapter, ValidationError
        try:
            entries = TypeAdapter(list[Guided]).validate_python(update.payload)
        except ValidationError:
            raise HTTPException(422, "训练目标数据格式有误") from None
        if len(entries)>100 or len({entry.id for entry in entries})!=len(entries):
            raise HTTPException(422, "训练目标数量或编号有误")
        old = {item["id"]: item for item in row.payload} if row else {}
        entries_by_id = {str(entry.id): entry for entry in entries}
        if any(item.get("status")!="draft" and key not in entries_by_id for key,item in old.items()):
            raise HTTPException(409, "请从目标详情修改正式目标")
        for key,entry in entries_by_id.items():
            item = old.get(key)
            if entry.status=="draft" and (not item or item.get("status")=="draft"):
                if entry.eventIds:
                    raise HTTPException(422, "草稿不能关联正式日程")
                continue
            if not item or any(entry.model_dump(mode="json")[field]!=item.get(field)
                               for field in ("goal","tasks","eventIds","pausedOn","phases")):
                raise HTTPException(409, "请从目标详情确认日程变更")
            if item["status"]==entry.status:
                continue
            if item["status"]!="active" or entry.status!="ended" or entry.messages or not entry.eventIds:
                raise HTTPException(409, "请从目标详情确认目标状态变更")
            complete = set(db.scalars(select(PlanEvent.sync_key).where(
                PlanEvent.owner_user_id==owner.id, PlanEvent.status=="done", PlanEvent.deleted_at.is_(None),
                PlanEvent.sync_key.in_([f"event:{value}" for value in entry.eventIds]))))
            if len(complete)!=len(entry.eventIds):
                raise HTTPException(409, "训练记录尚待同步")
            goal = db.get(Goal, entry.id)
            if goal and goal.owner_user_id==owner.id:
                goal.status="ended"
    if row is None:
        row = WorkspaceSection(owner_user_id=owner.id, kind=kind, revision=1, payload=update.payload)
        db.add(row)
    else:
        row.revision += 1
        row.payload = update.payload
    result = section_data(row)
    db.commit()
    return SuccessResponse(data={"outcome": "saved", **result})


@router.post("/app/presence")
def presence(payload: Presence, db: Db, request: Request, credentials: Bearer) -> SuccessResponse[dict]:
    limit_attempts(request, db, "foreground", 480)
    now = utc_now()
    db.execute(delete(AppPresence).where(AppPresence.seen_at < now - timedelta(minutes=3)))
    if payload.foreground:
        owner = None
        if credentials is not None:
            principal = authenticate(db, credentials.credentials, request.app.state.settings)
            if principal.user.role != "user":
                raise HTTPException(403, "请使用 App 用户账号")
            owner = lock_principal(db, principal).id
        statement = insert(AppPresence).values(connection_id=payload.connection_id, seen_at=now, owner_user_id=owner)
        db.execute(statement.on_duplicate_key_update(
            seen_at=statement.inserted.seen_at, owner_user_id=statement.inserted.owner_user_id))
    else:
        db.execute(delete(AppPresence).where(AppPresence.connection_id == payload.connection_id))
    db.commit()
    return SuccessResponse(data={"recorded": True})


@router.get("/admin/online")
def online(_: Admin, db: Db, response: Response) -> SuccessResponse[dict]:
    value = db.scalar(select(
        func.count(func.distinct(AppPresence.owner_user_id)) + func.count() - func.count(AppPresence.owner_user_id)
    ).select_from(AppPresence).where(AppPresence.seen_at >= utc_now() - timedelta(seconds=45)))
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data={"online": value})


def save_events(db: Db, principal: Current, events: list[AnalyticsInput]) -> None:
    throttle(db, "product_event", str(principal.user.id), 120)
    now = utc_now()
    rows = []
    for item in events:
        occurred = item.occurred_at
        moment = occurred.astimezone(UTC).replace(tzinfo=None) if occurred else now
        moment = min(now, max(now - timedelta(days=90), moment))
        rows.append({**item.model_dump(exclude={"occurred_at"}), "owner_user_id": principal.user.id, "created_at": moment})
    statement = insert(ProductEvent).values(rows)
    db.execute(statement.on_duplicate_key_update(id=statement.inserted.id))
    db.commit()


@router.post("/app/event")
def event(payload: AnalyticsInput, principal: Current, db: Db) -> SuccessResponse[dict]:
    save_events(db, principal, [payload])
    return SuccessResponse(data={"recorded": True})


@router.post("/app/events/batch")
def event_batch(payload: Annotated[list[AnalyticsInput], Field(min_length=1, max_length=50)],
                principal: Current, db: Db) -> SuccessResponse[dict]:
    save_events(db, principal, payload)
    return SuccessResponse(data={"recorded": len(payload)})


class RefuseRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


@router.post("/app/ai")
def ai(payload: AiRequest, principal: Current, db: Db, request: Request) -> SuccessResponse[dict]:
    settings = request.app.state.settings
    throttle(db, "managed_ai", str(principal.user.id), 18)
    started = perf_counter()
    key = deepseek_key(settings, db.get(AIProviderSecret, DEEPSEEK))
    issue = None
    reply = {}
    if not key:
        issue = "configuration"
    else:
        body = payload.model_dump(exclude={"app_version"}, exclude_none=True)
        body.setdefault("max_tokens", 4096)
        body.update(model=settings.ai_model, thinking={"type": "disabled"})
        encoded = json.dumps(body, ensure_ascii=False).encode()
        if len(encoded) > 500_000:
            raise HTTPException(413, "发送给 AI 的内容过长，请缩短后重试")
        upstream = UpstreamRequest("https://api.deepseek.com/chat/completions", data=encoded, headers={
            "Authorization": f"Bearer {key}", "Content-Type": "application/json",
        })
        try:
            with build_opener(RefuseRedirect()).open(upstream, timeout=35) as result:
                reply = json.loads(result.read(1_000_001))
            if not isinstance(reply, dict) or not reply.get("choices"):
                issue = "invalid_response"
        except HTTPError as error:
            issue = "configuration" if error.code in (401, 403) else "rate_limited" if error.code == 429 else "provider"
            error.close()
        except TimeoutError:
            issue = "timeout"
        except URLError as error:
            issue = "timeout" if isinstance(error.reason, TimeoutError) else "network"
        except (UnicodeError, ValueError):
            issue = "invalid_response"
    db.add(ProductEvent(
        id=uuid4(), owner_user_id=principal.user.id, name="ai_failure" if issue else "ai_success",
        app_version=payload.app_version, model=settings.ai_model, category=issue, created_at=utc_now(),
        duration_ms=round((perf_counter() - started) * 1000),
    ))
    db.commit()
    if issue:
        message = "服务器尚未配置 AI 助教" if issue == "configuration" else "AI 服务暂不可用，请稍后重试"
        raise HTTPException(503 if issue == "configuration" else 502, {"code": f"ai_{issue}", "message": message})
    return SuccessResponse(data=reply)
