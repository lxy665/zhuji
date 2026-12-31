"""Administrator views for operational summaries and authorized drill-down."""
from datetime import UTC, date, datetime, timedelta
from statistics import median
from typing import Annotated, Literal
from urllib.parse import unquote

from fastapi import APIRouter, Header, HTTPException, Query, Response
from sqlalchemy import func, select, text

from app.api.accounts import Admin, Db
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import Goal, OperationEvent, PlanEvent, ProductEvent, User
from app.services.accounts import masked_email
from app.services.insights import LOCAL_OFFSET, date_range, local_date, user_selection
from app.services.plan_comparison import CHOICES

router = APIRouter(prefix="/admin/operations", tags=["Operations"])
Area = Literal["", "sync", "agent", "solver", "replan", "share", "challenge"]
Step = Literal["", "write", "read", "workspace", "assistant", "interview", "initial", "preview",
               "decision", "create", "copy", "calendar_copy", "join", "leave", "board", "admin_board", "create_join", "compare", "comparison_choice"]


@router.get("")
def operations(
    _: Admin, db: Db, response: Response, area: Area = "", step: Step = "", start: date | None = None,
    end: date | None = None, outcome: Annotated[str, Query(max_length=24, pattern=r"^[a-z_]*$")] = "",
    version: Annotated[str, Query(max_length=24)] = "",
    request_id: Annotated[str, Query(pattern=r"^(?:[a-f0-9]{32})?$")] = "",
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
    email: Annotated[str, Header(alias="X-Admin-Email-Filter", max_length=2300)] = "",
):
    end = end or local_date(utc_now())
    start = start or end - timedelta(days=29)
    if start < date(1900, 1, 1) or end == date.max or not 0 <= (end - start).days <= 365:
        raise HTTPException(422, "请选择 1 至 366 天的查询范围")
    event = OperationEvent
    first = datetime.combine(start, datetime.min.time()) - LOCAL_OFFSET
    until = datetime.combine(end + timedelta(days=1), datetime.min.time()) - LOCAL_OFFSET
    base = [event.created_at >= first, event.created_at < until]
    if area:
        base.append(event.area == area)
    if version:
        base.append(func.coalesce(event.app_version, "unknown") == version)
    if email:
        base.append(event.owner_id.in_(select(User.id).where(User.email == unquote(email).strip().casefold())))
    filters = list(base)
    if step == "create_join":
        filters.append(event.step.in_(("create", "join")))
    elif step:
        filters.append(event.step == step)
    if request_id:
        filters.append(event.request_id == request_id)
    if outcome == "abnormal":
        filters.append(event.outcome.in_(("failed", "timeout", "infeasible", "conflict", "rate_limited", "blocked")))
    elif outcome:
        filters.append(event.outcome == outcome)

    total = db.scalar(select(func.count()).select_from(event).where(*filters))
    page = min(page, max(1, (total + 19) // 20))
    rows = db.execute(select(event, User).outerjoin(User, event.owner_id == User.id)
                      .where(*filters).order_by(event.created_at.desc(), event.request_id.desc())
                      .limit(20).offset((page - 1) * 20))
    items = [{"date": row.created_at.replace(tzinfo=UTC), "request_id": row.request_id,
              "area": row.area, "step": row.step, "outcome": row.outcome, "status": row.http_status,
              "ms": row.duration_ms, "solver_ms": row.solver_ms, "version": row.app_version,
              "account": masked_email(account.email) if account is not None and account.archived_at is None else None,
              "user_id": account.id if account is not None and account.archived_at is None else None,
              "app_account": account is not None and account.role == "user",
              "detail": row.detail_code, "resource": row.resource_id} for row, account in rows]
    by_day = {day: {} for day in date_range(start, end)}
    local_day = func.date(event.created_at + text("INTERVAL 8 HOUR"))
    totals: dict[str, int] = {}
    for day, domain, task, result, count in db.execute(
        select(local_day, event.area, event.step, event.outcome, func.count()).where(*base)
        .group_by(local_day, event.area, event.step, event.outcome)
    ):
        key = f"{domain}.{task}.{result}"
        by_day[day][key] = count
        totals[key] = totals.get(key, 0) + count
    challenge_people = db.scalar(select(func.count(func.distinct(event.owner_id))).where(
        *base, event.area == "challenge", event.step.in_(("create", "join")), event.outcome == "success"))
    versions = list(db.scalars(select(func.distinct(event.app_version))
                               .where(event.created_at >= first, event.created_at < until,
                                      event.app_version.is_not(None)).order_by(event.app_version)))
    response.headers["Cache-Control"] = "no-store"
    from app.api.releases import published_versions
    versions = list(dict.fromkeys([*published_versions(), *versions]))
    return SuccessResponse(data={"items": items, "total": total, "page": page, "versions": versions,
                                 "summary": totals, "challenge_people": challenge_people,
                                 "daily": [{"date": day, "counts": counts} for day, counts in by_day.items()]})


@router.get("/plan-comparisons")
def plan_comparisons(_: Admin, db: Db, response: Response, start: date, end: date,
                     version: Annotated[str, Query(max_length=24)] = ""):
    if start < date(1900, 1, 1) or end == date.max or not 0 <= (end - start).days <= 365:
        raise HTTPException(422, "请选择 1 至 366 天的查询范围")
    first = datetime.combine(start, datetime.min.time()) - LOCAL_OFFSET
    until = datetime.combine(end + timedelta(days=1), datetime.min.time()) - LOCAL_OFFSET
    event = OperationEvent
    filters = [event.created_at >= first, event.created_at < until, event.area.in_(("solver", "replan"))]
    if version:
        filters.append(event.app_version == version)
    areas = {area: {"area": area, "requests": 0, "multiple": 0, "fallback": 0, "failures": 0,
                    "median_ms": None, "choices": dict.fromkeys(CHOICES, 0)} for area in ("solver", "replan")}
    query = select(event.area, event.outcome, event.duration_ms).where(*filters, event.step == "compare")
    durations = {"solver": [], "replan": []}
    for area, outcome, duration in db.execute(query):
        summary = areas[area]
        summary["requests"] += 1
        if outcome in ("multiple", "fallback", "single"):
            durations[area].append(duration)
            if outcome != "single":
                summary[outcome] += 1
        else:
            summary["failures"] += 1
    query = (select(event.area, event.detail_code, func.count())
             .where(*filters, event.step.in_(("comparison_choice", "decision")),
                    event.outcome == "accepted", event.detail_code.in_(CHOICES))
             .group_by(event.area, event.detail_code))
    for area, choice, count in db.execute(query):
        areas[area]["choices"][choice] = count
    for area, times in durations.items():
        if times:
            areas[area]["median_ms"] = round(median(times))
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data={"items": list(areas.values())})


@router.get("/records")
def records(
    _: Admin, db: Db, response: Response, kind: Literal["active", "goals", "plans"],
    start: date, end: date,
    status: Literal["", "done", "partial", "skipped", "overdue", "pending", "future"] = "",
    page: Annotated[int, Query(ge=1, le=1_000_000)] = 1,
):
    if start < date(1900, 1, 1) or end == date.max or not 0 <= (end - start).days <= 365:
        raise HTTPException(422, "请选择 1 至 366 天的查询范围")
    first = datetime.combine(start, datetime.min.time()) - LOCAL_OFFSET
    until = datetime.combine(end + timedelta(days=1), datetime.min.time()) - LOCAL_OFFSET
    if kind == "active":
        recent = (select(ProductEvent.owner_user_id.label("owner"), func.max(ProductEvent.created_at).label("latest"))
                  .where(ProductEvent.name == "app_open", ProductEvent.created_at >= first, ProductEvent.created_at < until)
                  .group_by(ProductEvent.owner_user_id).subquery())
        base = (select(User.id, User.email, recent.c.latest.label("when"), User.id.label("record"), User.role.label("state"))
                .join(recent, recent.c.owner == User.id))
    elif kind == "goals":
        base = (select(User.id, User.email, Goal.created_at.label("when"), Goal.id.label("record"), Goal.status.label("state"))
                .join(Goal, Goal.owner_user_id == User.id).where(Goal.created_at >= first, Goal.created_at < until))
    else:
        base = (select(User.id, User.email, PlanEvent.scheduled_date.label("when"), PlanEvent.id.label("record"),
                       PlanEvent.status.label("state")).join(PlanEvent, PlanEvent.owner_user_id == User.id)
                .where(PlanEvent.deleted_at.is_(None), PlanEvent.scheduled_date.between(start, end)))
        if status in ("overdue", "future"):
            today = local_date(utc_now())
            dates = PlanEvent.scheduled_date < today if status == "overdue" else PlanEvent.scheduled_date > today
            base = base.where(PlanEvent.status == "pending", dates)
        elif status:
            base = base.where(PlanEvent.status == status)
    base = base.where(*user_selection("all")).subquery()
    total = db.scalar(select(func.count()).select_from(base))
    page = min(page, max(1, (total + 19) // 20))
    rows = db.execute(select(base).order_by(base.c["when"].desc(), base.c.record).offset((page - 1) * 20).limit(20)).mappings()
    items = [{"account": masked_email(row["email"]), "user_id": row["id"], "id": row["record"],
              "date": local_date(row["when"]) if isinstance(row["when"], datetime) else row["when"],
              "status": status if status in ("overdue", "future") and kind == "plans" else row["state"]} for row in rows]
    response.headers["Cache-Control"] = "no-store"
    return SuccessResponse(data={"items": items, "page": page, "total": total})
