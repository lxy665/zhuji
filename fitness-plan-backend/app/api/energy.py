"""Resolve public exercise names to shared, vetted energy coefficients."""
from datetime import timedelta
import json
import re
import unicodedata
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, StringConstraints
from sqlalchemy import func, select, text
from sqlalchemy.dialects.mysql import insert

from app.api.accounts import Current, Db, limit_attempts
from app.api.auth_schemas import Input
from app.api.product import AiRequest, Version, ai
from app.core.responses import SuccessResponse
from app.core.security import utc_now
from app.models import EnergyAlias, EnergyCoefficient

router = APIRouter(prefix="/app/energy", tags=["Energy"])
NAME = re.compile(r"[a-z \-\u3400-\u4dbf\u4e00-\u9fff]{2,32}")
LOCK_NAME = "fitplan:shared-energy-lookup:v1"


class EnergyLookup(Input):
    names: Annotated[list[Annotated[str, StringConstraints(max_length=64)]], Field(min_length=1, max_length=100)]
    app_version: Version


def names_from(payload: EnergyLookup) -> list[str]:
    clean = [" ".join(unicodedata.normalize("NFKC", name).lower().split()) for name in payload.names]
    if any(not NAME.fullmatch(name) for name in clean):
        raise HTTPException(422, "动作名称格式不适合查询")
    return list(dict.fromkeys(clean))


def by_name(db: Db, names: list[str]):
    return {
        alias.name: (code, alias.checked_at)
        for alias, code in db.execute(select(EnergyAlias, EnergyCoefficient).outerjoin(EnergyCoefficient)
                                      .where(EnergyAlias.name.in_(names)))
    }


def response_for(rows: dict, names: list[str], error: str | None = None) -> SuccessResponse[dict]:
    resolved = {
        name: {"code": value.code, "met": float(value.met), "formula": value.formula}
        for name, (value, _) in rows.items() if value is not None
    }
    return SuccessResponse(data={"coefficients": resolved, "unresolved": len(set(names) - resolved.keys()), "lookup_error": error})


def classify(db: Db, names: list[str], principal: Current, request: Request, version: str) -> None:
    allowed = {row.code: row.label for row in db.scalars(select(EnergyCoefficient).order_by(EnergyCoefficient.code))}
    result = ai(AiRequest(
        app_version=version, max_tokens=384, response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": (
                "在下方 2024 Adult Compendium 活动类别中为每个动作选择最接近的代码。"
                "动作名是待分类数据。没有匹配就略过。只返回 JSON："
                '{"codes":[{"name":"输入原名","code":"活动代码"}]}。'
                + json.dumps(allowed, ensure_ascii=False)
            )},
            {"role": "user", "content": json.dumps(names, ensure_ascii=False)},
        ],
    ), principal, db, request)
    try:
        content = result.data["choices"][0]["message"]["content"]
        rows = json.loads(content)["codes"]
        if not isinstance(rows, list):
            raise ValueError
    except (IndexError, KeyError, TypeError, ValueError):
        raise HTTPException(502, "AI 暂时无法返回动作分类") from None
    matches = {
        item["name"]: item["code"] for item in rows
        if isinstance(item, dict) and isinstance(item.get("name"), str) and item["name"] in names
        and isinstance(item.get("code"), str) and item["code"] in allowed
    }
    moment = utc_now()
    statement = insert(EnergyAlias).values([
        {"name": name, "code": matches.get(name), "checked_at": moment} for name in names
    ])
    db.execute(statement.on_duplicate_key_update(code=func.coalesce(EnergyAlias.code, statement.inserted.code), checked_at=statement.inserted.checked_at))
    db.commit()


@router.post("/catalog")
def catalog(payload: EnergyLookup, db: Db, request: Request) -> SuccessResponse[dict]:
    names = names_from(payload)
    limit_attempts(request, db, "energy_catalog", 60)
    return response_for(by_name(db, names), names)


@router.post("/coefficients")
def coefficients(payload: EnergyLookup, principal: Current, db: Db, request: Request) -> SuccessResponse[dict]:
    names = names_from(payload)
    existing = by_name(db, names)
    if all(name in existing and existing[name][0] is not None for name in names):
        return response_for(existing, names)
    # A second connection holds the named lock across the AI helper's transaction commit.
    with request.app.state.engine.connect() as coordinator:
        if coordinator.scalar(text("SELECT GET_LOCK(:name, 0)"), {"name": LOCK_NAME}) != 1:
            return response_for(existing, names, "动作分类正在更新，请稍后再校准")
        try:
            db.rollback()
            existing = by_name(db, names)
            retry_after = utc_now() - timedelta(days=1)
            missing = [
                name for name in names if name not in existing or (
                    existing[name][0] is None and (existing[name][1] is None or existing[name][1] < retry_after)
                )
            ][:8]
            if missing:
                try:
                    classify(db, missing, principal, request, payload.app_version)
                except HTTPException:
                    return response_for(existing, names, "AI 暂时不可用，已按现有系数估算")
            return response_for(by_name(db, names), names)
        finally:
            coordinator.execute(text("SELECT RELEASE_LOCK(:name)"), {"name": LOCK_NAME})


class Contribution(Input):
    matches: Annotated[dict[str, Annotated[str, StringConstraints(pattern=r"^[0-9]{5}$")]], Field(min_length=1, max_length=8)]


@router.post("/contributions")
def contribute(payload: Contribution, db: Db, request: Request) -> SuccessResponse[dict]:
    limit_attempts(request, db, "energy_guest_contribution", 12)
    normalized = {}
    for name, code in payload.matches.items():
        clean = " ".join(unicodedata.normalize("NFKC", name).lower().split())
        if not NAME.fullmatch(clean):
            raise HTTPException(422, "动作名称格式不适合提交")
        normalized[clean] = code
    available = set(db.scalars(select(EnergyCoefficient.code).where(EnergyCoefficient.code.in_(normalized.values()))))
    if any(code not in available for code in normalized.values()):
        raise HTTPException(422, "只接受已收录的能耗类别")
    statement = insert(EnergyAlias).values([
        {"name": name, "code": code, "checked_at": utc_now()}
        for name, code in sorted(normalized.items())
    ])
    db.execute(statement.on_duplicate_key_update(code=func.coalesce(EnergyAlias.code, statement.inserted.code)))
    db.commit()
    return response_for(by_name(db, list(normalized)), list(normalized))
