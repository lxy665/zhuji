"""Allowlisted operational events, independent of request and business data."""
import re

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.logging import logger
from app.core.security import utc_now
from app.models import OperationEvent

VERSION = re.compile(r"[A-Za-z0-9.+-]{1,24}")
CODE = re.compile(r"[a-z0-9_]{1,40}")
ROUTES = {
    ("POST", "/sync/mutations"): ("sync", "write", True),
    ("GET", "/sync/changes"): ("sync", "read", False),
    ("GET", "/sync/workspace"): ("sync", "workspace", False),
    ("POST", "/sync/workspace/{kind}"): ("sync", "workspace", True),
    ("POST", "/app/ai"): ("agent", "assistant", True),
    ("POST", "/planning/interview"): ("agent", "interview", True),
    ("POST", "/planning/solve"): ("solver", "initial", True),
    ("POST", "/planning/compare"): ("solver", "compare", True),
    ("POST", "/planning/apply"): ("solver", "comparison_choice", False),
    ("POST", "/planning/replan/{goal_id}/{revision_id}/compare"): ("replan", "compare", True),
    ("POST", "/planning/replan/preview"): ("replan", "preview", True),
    ("POST", "/planning/replan/{goal_id}/{revision_id}/{action}"): ("replan", "decision", True),
    ("POST", "/plan-shares/create"): ("share", "create", True),
    ("POST", "/plan-shares/preview"): ("share", "preview", True),
    ("POST", "/plan-shares/copy"): ("share", "copy", True),
    ("POST", "/plan-shares/calendar-copy"): ("share", "calendar_copy", True),
    ("POST", "/challenges"): ("challenge", "create", True),
    ("POST", "/challenges/join"): ("challenge", "join", True),
    ("POST", "/challenges/{challenge_id}/join"): ("challenge", "join", True),
    ("POST", "/challenges/{challenge_id}/leave"): ("challenge", "leave", True),
    ("GET", "/challenges/{challenge_id}"): ("challenge", "board", False),
    ("GET", "/admin/challenges/{challenge_id}"): ("challenge", "admin_board", False),
}


def operation(request, outcome=None, *, resource_id=None, skip=False, detail=None):
    request.state.operation_outcome = outcome
    request.state.operation_resource = resource_id
    request.state.operation_replay = skip
    request.state.operation_detail = detail


def solver_result(request, result, task_count):
    outcome = ("feasible" if result["valid"] else
               {"UNKNOWN": "timeout", "INFEASIBLE": "infeasible"}.get(result["status"], "failed"))
    elapsed = result.get("elapsed")
    request.state.operation_solver = (outcome, None if elapsed is None else round(elapsed * 1000),
                                      "small" if task_count <= 8 else "medium" if task_count <= 24 else "large")
    return outcome


def record_operation(engine, request, route_path, http_status, elapsed):
    route = ROUTES.get((request.method, route_path))
    if route is None or getattr(request.state, "operation_replay", False):
        return
    area, step, include_success = route
    outcome = getattr(request.state, "operation_outcome", None)
    if outcome is None:
        if http_status < 400 and not include_success:
            return
        outcome = ("failed" if http_status >= 500 else
                   {409: "conflict", 429: "rate_limited", 401: "denied", 403: "denied"}.get(
                       http_status, "invalid" if http_status >= 400 else "success"))
    version = request.headers.get("x-app-version", "")
    detail = getattr(request.state, "operation_detail", None) or getattr(request.state, "error_code", "")
    solver, solver_ms, band = getattr(request.state, "operation_solver", (None, None, None))
    event = OperationEvent(
        request_id=request.state.request_id, created_at=utc_now(), area=area, step=step, outcome=outcome,
        http_status=http_status, duration_ms=elapsed, app_version=version if VERSION.fullmatch(version) else None,
        owner_id=getattr(request.state, "user_id", None),
        resource_id=getattr(request.state, "operation_resource", None),
        detail_code=detail if CODE.fullmatch(detail) else None, solver_status=solver, solver_ms=solver_ms, task_band=band,
    )
    logger.info("operation_completed", extra={"request_id": event.request_id, "stage": area, "step": step,
                                             "outcome": outcome, "duration_ms": elapsed, "solver_ms": solver_ms})
    try:
        with Session(engine) as db, db.begin():
            db.add(event)
    except SQLAlchemyError as exc:
        logger.warning("operation_record_failed", extra={"request_id": event.request_id, "stage": area,
                                                         "error_type": type(exc).__name__})
