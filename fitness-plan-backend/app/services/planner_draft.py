"""Validate the confirmed goal and translate model draft JSON into mobile tasks."""
from json import JSONDecoder, loads
import re
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import Field, StringConstraints, model_validator

from app.api.auth_schemas import Input
from app.api.goals import GoalInput
from app.services.planner import Group, MAX_TASKS

CONFIRMED = re.compile(r"^条件已确认。只返回任务草案；请安排 ([0-9]{1,2}) 次必排训练。条件：")
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class DraftItem(Input):
    action: Label
    mode: Literal["reps", "time"]
    sets: Annotated[int, Field(strict=True, ge=1, le=20)]
    reps: Annotated[int, Field(strict=True, ge=1, le=150)] | None = None
    targetSec: Annotated[int, Field(strict=True, ge=1, le=1800)]
    restSec: Annotated[int, Field(strict=True, ge=0, le=600)]
    weightKg: Annotated[float, Field(strict=True, ge=0, le=999, allow_inf_nan=False)] | None = None
    note: Annotated[str, Field(max_length=250)] | None = None

    @model_validator(mode="after")
    def require_reps(self):
        if self.mode == "reps" and self.reps is None:
            raise ValueError("计次动作缺少次数")
        return self


class DraftRow(Input):
    phase: Label
    name: Label
    minutes: Annotated[int, Field(strict=True, ge=1, le=240)]
    group: Group
    equipment: Annotated[list[Annotated[str, StringConstraints(max_length=40)]], Field(max_length=12)]
    required: Annotated[bool, Field(strict=True)]
    priority: Literal["low", "medium", "high"]
    prerequisites: Annotated[list[Annotated[int, Field(strict=True, ge=0, lt=MAX_TASKS)]], Field(max_length=MAX_TASKS)]
    criteria: Annotated[str, Field(max_length=500)] = ""
    items: Annotated[list[DraftItem], Field(min_length=1, max_length=20)]


class ModelDraft(Input):
    tasks: Annotated[list[DraftRow], Field(min_length=1, max_length=MAX_TASKS)]


def confirmed_goal(message: str) -> tuple[int, GoalInput] | None:
    match = CONFIRMED.match(message)
    if match is None:
        return None
    count = int(match[1])
    try:
        raw, end = JSONDecoder().raw_decode(message, match.end())
        goal = GoalInput.model_validate(raw)
        if not 1 <= count <= MAX_TASKS or not message[end:].startswith("。已有记录："):
            raise ValueError
    except ValueError:
        raise HTTPException(422, "请检查已确认的训练条件后重新预览") from None
    return count, goal


def draft_tasks(content: str, count: int, goal: GoalInput, templates: int | None) -> list[dict]:
    # Some compatible providers wrap otherwise valid JSON in a Markdown block.
    content = content.strip()
    if content.startswith(("```json\n", "```\n")) and content.endswith("```"):
        content = content.split("\n", 1)[1][:-3].strip()
    rows = ModelDraft.model_validate(loads(content)).tasks
    if templates is not None:
        if len(rows) > templates or any(not row.required for row in rows):
            raise ValueError("训练模板数量或必排标记有误")
    elif sum(row.required for row in rows) != count:
        raise ValueError("必排训练次数有误")

    conditions = goal.availability
    kit = {name.strip().casefold() for name in conditions.equipment.split("、") if name.strip()}
    blocked = [name.strip().casefold() for name in conditions.restrictions.split("、") if name.strip()]
    for index, row in enumerate(rows):
        deps = row.prerequisites
        if len(set(deps)) != len(deps) or any(dep >= index for dep in deps):
            raise ValueError("先修关系有误")
        if (row.minutes > conditions.minutes_per_session
            or any(name.strip().casefold() not in kit for name in row.equipment)
            or any(word in item.action.casefold() for item in row.items for word in blocked)):
            raise ValueError("草案与训练条件冲突")

    if templates is None:
        return [row.model_dump(exclude_none=True) for row in rows]

    tasks = []
    for index in range(count):
        offset = index % len(rows)
        row = rows[offset]
        task = row.model_dump(exclude_none=True)
        task["prerequisites"] = [index - offset + dep for dep in row.prerequisites]
        tasks.append(task)
    return tasks
