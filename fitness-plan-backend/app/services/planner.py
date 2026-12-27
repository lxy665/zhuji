"""Bounded CP-SAT planning plus independent verification."""
from collections import defaultdict
from datetime import date, timedelta
from graphlib import CycleError, TopologicalSorter
import re
from time import perf_counter
from typing import Annotated, Literal
from uuid import UUID

import ortools
from ortools.sat.python import cp_model
from pydantic import Field, model_validator

from app.api.auth_schemas import Input
from app.api.goals import GoalInput
from app.api.sync_schemas import WorkoutPayload

SEED = 47
LIMIT = 3
MAX_TASKS = 84
Group = Literal["legs", "push", "pull", "core", "cardio", "mobility"]


class TaskDraft(Input):
    id: UUID
    phase: Annotated[str, Field(min_length=1, max_length=120)]
    workout: WorkoutPayload
    group: Group
    equipment: Annotated[list[str], Field(max_length=12)] = Field(default_factory=list)
    priority: Literal["low", "medium", "high"] = "medium"
    required: bool = True
    prerequisites: Annotated[list[UUID], Field(max_length=32)] = Field(default_factory=list)
    criteria: Annotated[str, Field(max_length=500)] = ""
    replacementFor: UUID | None = None


class Slot(Input):
    id: UUID
    date: date
    minute: Annotated[int, Field(ge=0, lt=1440)]


class Busy(Input):
    date: date
    minute: Annotated[int, Field(ge=0, lt=1440)]
    duration: Annotated[int, Field(ge=1, le=1440)]
    group: Group | None = None


class SlotLimit(Input):
    after: date | None = None
    before: date | None = None


class Schedule(Input):
    goal: GoalInput
    tasks: Annotated[list[TaskDraft], Field(min_length=1, max_length=MAX_TASKS)]
    busy: Annotated[list[Busy], Field(max_length=900)] = Field(default_factory=list)
    preferred: Annotated[list[Slot], Field(max_length=MAX_TASKS)] = Field(default_factory=list)
    fixed_start: bool = False
    minimize_changes: bool = False
    limits: dict[UUID, SlotLimit] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_tasks(self):
        graph = {task.id: task.prerequisites for task in self.tasks}
        if (self.goal.end_date - self.goal.start_date).days >= 84:
            raise ValueError("每次最多安排 12 周训练")
        if not any(task.required for task in self.tasks):
            raise ValueError("计划至少需要一项必排任务")
        if len(graph) != len(self.tasks) or any(
            len(set(deps)) != len(deps) or set(deps) - graph.keys() for deps in graph.values()
        ):
            raise ValueError("任务编号或先修关系有误")
        try:
            tuple(TopologicalSorter(graph).static_order())
        except CycleError:
            raise ValueError("训练任务的先修关系形成了循环") from None
        return self


def week(day):
    return day - timedelta(days=day.weekday())


def available(task, goal):
    a = goal.availability
    kit = {x.strip().casefold() for x in a.equipment.split("、") if x.strip()}
    blocked = [x.strip().casefold() for x in a.restrictions.split("、") if x.strip()]
    return (bool(task.workout.items) and task.workout.durationMin <= a.minutes_per_session
            and all(x.strip().casefold() in kit for x in task.equipment)
            and not any(word in item.action.casefold() for item in task.workout.items for word in blocked))


def exercise_group(names):
    known = (
        (r"深蹲|腿举|硬拉|弓步|腿弯举|臀桥|squat|deadlift|lunge", "legs"),
        (r"卧推|俯卧撑|推举|bench|push.?up|overhead press", "push"),
        (r"引体|下拉|划船|pull.?up|row", "pull"),
        (r"卷腹|平板支撑|腹肌|crunch|plank", "core"),
    )
    groups = {group for name in names for pattern, group in known if re.search(pattern, name, re.I)}
    return next(iter(groups)) if len(groups)==1 else None


def recovery(group):
    return group in ("legs", "push", "pull", "core")


def options(spec, task):
    if not available(task, spec.goal):
        return
    goal, a = spec.goal, spec.goal.availability
    start, end = a.start_time.hour * 60 + a.start_time.minute, a.end_time.hour * 60 + a.end_time.minute
    busy_by_day = defaultdict(list)
    for b in spec.busy:
        busy_by_day[b.date].append(b)
    recovery_days = {b.date for b in spec.busy if b.group == task.group and recovery(task.group)}
    limits = spec.limits.get(task.id)
    ideal = next((slot for slot in spec.preferred if slot.id == task.id), None) if spec.minimize_changes else None
    for offset in range((goal.end_date-goal.start_date).days+1):
        day = goal.start_date + timedelta(days=offset)
        if limits and ((limits.after and day <= limits.after) or (limits.before and day >= limits.before)):
            continue
        if day.isoweekday() not in a.weekdays or any(
            day + timedelta(days=k) in recovery_days for k in (-1, 0, 1)
        ):
            continue
        duration = task.workout.durationMin
        blocks = busy_by_day[day]
        if sum(b.duration for b in blocks) + duration > a.minutes_per_session:
            continue
        preferred = [start] if spec.fixed_start else sorted({start, *[b.minute+b.duration for b in blocks]})
        if not spec.fixed_start and ideal and day == ideal.date:
            preferred.insert(0, ideal.minute)
        for minute in preferred:
            if minute >= start and minute+duration <= end and all(
                minute+duration <= b.minute or b.minute+b.duration <= minute for b in blocks
            ):
                yield day, minute
                break


def validate(spec, slots):
    tasks = {t.id: t for t in spec.tasks}
    chosen = {s.id: s for s in slots}
    if len(chosen) != len(slots) or set(chosen)-tasks.keys() or any(t.required and t.id not in chosen for t in spec.tasks):
        return False
    days = set()
    minutes = defaultdict(int)
    sessions = defaultdict(int)
    for b in spec.busy:
        minutes[week(b.date)] += b.duration
        sessions[week(b.date)] += 1
    for s in slots:
        t = tasks[s.id]
        if (s.date, s.minute) not in set(options(spec, t)) or s.date in days:
            return False
        if any(dep not in chosen or chosen[dep].date >= s.date for dep in t.prerequisites):
            return False
        if recovery(t.group) and any(other.id != s.id and tasks[other.id].group == t.group
                                     and abs((other.date-s.date).days) < 2 for other in slots):
            return False
        days.add(s.date)
        w = week(s.date)
        minutes[w] += t.workout.durationMin
        sessions[w] += 1
        if minutes[w] > spec.goal.availability.minutes_per_week or sessions[w] > spec.goal.availability.sessions_per_week:
            return False
    return True


def feasible_seed(spec, options_by_task):
    """Try a legal assignment before optimization. A failed attempt does not prove infeasibility."""
    tasks = {task.id: task for task in spec.tasks}
    required = {task.id for task in spec.tasks if task.required}
    dependencies = list(required)
    while dependencies:
        for dependency in tasks[dependencies.pop()].prerequisites:
            if dependency not in required:
                required.add(dependency)
                dependencies.append(dependency)

    preferences = {slot.id: slot.date for slot in spec.preferred}
    a = spec.goal.availability
    fixed_sessions, fixed_minutes = defaultdict(int), defaultdict(int)
    for block in spec.busy:
        fixed_sessions[week(block.date)] += 1
        fixed_minutes[week(block.date)] += block.duration

    for reverse in (False, True):
        sessions, minutes = fixed_sessions.copy(), fixed_minutes.copy()
        chosen, occupied = {}, {}
        remaining = required.copy()
        while remaining:
            candidates = []
            for task in spec.tasks:
                if task.id not in remaining or any(dep not in chosen for dep in task.prerequisites):
                    continue
                duration = task.workout.durationMin
                ready = max((chosen[dep].date for dep in task.prerequisites), default=None)
                legal = [(day, minute) for day, minute in options_by_task[task.id]
                         if day not in occupied and (ready is None or day > ready)
                         and sessions[week(day)] < a.sessions_per_week
                         and minutes[week(day)] + duration <= a.minutes_per_week
                         and (not recovery(task.group) or all(
                             occupied.get(day + timedelta(days=k)) != task.group for k in (-1, 1)))]
                if not legal:
                    break
                candidates.append((len(legal), task, legal))
            else:
                if not candidates:
                    break
                _, task, legal = min(candidates, key=lambda item: item[0])
                ideal = preferences.get(task.id)
                day, minute = min(legal, key=lambda item: (
                    abs((item[0] - ideal).days) if ideal else 0, item[0].toordinal() * (-1 if reverse else 1)))
                chosen[task.id] = Slot(id=task.id, date=day, minute=minute)
                remaining.remove(task.id)
                occupied[day] = task.group
                sessions[week(day)] += 1
                minutes[week(day)] += task.workout.durationMin
                continue
            break
        if not remaining and validate(spec, list(chosen.values())):
            return list(chosen.values())
    return []


def solve(spec, *, time_limit=LIMIT):
    started = perf_counter()
    model = cp_model.CpModel()
    choices = {}
    day_cells, week_cells, muscle_cells = defaultdict(list), defaultdict(list), defaultdict(list)
    objectives = []
    day_vars = {}
    present = {}
    preferences = {slot.id: slot for slot in spec.preferred}
    options_by_task = {task.id: list(options(spec, task)) for task in spec.tasks}
    seed = feasible_seed(spec, options_by_task) if time_limit > 0 else []
    hinted = {slot.id: slot for slot in seed}
    referenced = {dependency for task in spec.tasks for dependency in task.prerequisites}
    equivalent = {}
    for order, t in enumerate(spec.tasks):
        entries = []
        for day, minute in options_by_task[t.id]:
            offset = (day-spec.goal.start_date).days
            cell = model.new_bool_var(f"task_{order}_{offset}")
            entries.append((cell, day, minute, offset))
            if hinted:
                model.add_hint(cell, int(t.id in hinted and hinted[t.id].date == day))
            day_cells[day].append(cell)
            week_cells[week(day)].append((cell, t.workout.durationMin))
            muscle_cells[t.group, day].append(cell)
            penalty = offset + minute // 60
            if ideal := preferences.get(t.id):
                penalty += abs((day-ideal.date).days)*8 + abs(minute-ideal.minute)//15
                if spec.minimize_changes and (day != ideal.date or minute != ideal.minute):
                    penalty += 1000
            objectives.append(cell * penalty)
        choices[t.id] = entries
        selected = model.new_bool_var(f"present_{order}")
        model.add(sum(v for v, *_ in entries) == selected)
        present[t.id] = selected
        if t.required:
            model.add(selected == 1)
        else:
            objectives.append((1-selected)*({"high": 5000, "medium": 3500, "low": 2000}[t.priority]))
        day_var = model.new_int_var(0, 84, f"day_{order}")
        model.add(day_var == sum(v*offset for v, _, _, offset in entries))
        day_vars[t.id] = day_var
        if t.required and not t.prerequisites and t.id not in referenced and t.id not in preferences:
            key = (t.group, t.workout.durationMin, tuple(options_by_task[t.id]))
            if key in equivalent:
                model.add(equivalent[key] < day_var)
            equivalent[key] = day_var
    for t in spec.tasks:
        for required in t.prerequisites:
            model.add(present[required] == 1).only_enforce_if(present[t.id])
            model.add(day_vars[required] < day_vars[t.id]).only_enforce_if(present[t.id])
    for day, cells in day_cells.items():
        model.add(sum(cells) <= 1)
    for (group, day), cells in muscle_cells.items():
        if recovery(group):
            model.add(sum(cells + muscle_cells.get((group, day+timedelta(days=1)), [])) <= 1)
    for w, entries in week_cells.items():
        old = [b for b in spec.busy if week(b.date) == w]
        count = sum(v for v, _ in entries)
        model.add(count <= max(0, spec.goal.availability.sessions_per_week-len(old)))
        model.add(sum(v*d for v,d in entries) <= max(0, spec.goal.availability.minutes_per_week-sum(b.duration for b in old)))
        crowded = model.new_int_var(0, MAX_TASKS, f"crowded_{w}")
        model.add(crowded >= count-1)
        objectives.append(crowded*25)
    model.minimize(sum(objectives))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit
    solver.parameters.num_workers = 1
    solver.parameters.random_seed = SEED
    status = solver.solve(model)
    if status == cp_model.UNKNOWN and not seed and time_limit == LIMIT:
        solver.parameters.max_time_in_seconds = 4
        solver.parameters.num_workers = 2
        status = solver.solve(model)
    raw = solver.status_name(status)
    slots = []
    checked = False
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        slots = [Slot(id=key, date=d, minute=m) for key, entries in choices.items()
                 for v,d,m,_ in entries if solver.boolean_value(v)]
        checked = validate(spec, slots)
        if not checked:
            slots = []
    if status == cp_model.UNKNOWN and seed:
        slots = seed
        checked = True
    slots.sort(key=lambda slot: (slot.date, slot.minute))
    chosen = {s.id for s in slots}
    effective = "FEASIBLE" if checked and status == cp_model.UNKNOWN else raw
    return {"status": effective if checked or status not in (cp_model.OPTIMAL, cp_model.FEASIBLE) else "MODEL_INVALID",
            "raw_status": raw, "valid": checked, "slots": slots,
            "unscheduled": [{"id": t.id, "reason": "可用时段或训练约束不足"} for t in spec.tasks
                            if checked and not t.required and t.id not in chosen],
            "objective": solver.objective_value if checked and status != cp_model.UNKNOWN else None,
            "elapsed": round(perf_counter()-started, 3), "version": ortools.__version__, "seed": SEED, "limit": time_limit}
