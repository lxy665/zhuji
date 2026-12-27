from dataclasses import dataclass
from datetime import UTC, timedelta
from hashlib import sha256
import json
from random import Random
from time import perf_counter
from typing import Annotated, Literal
from uuid import uuid4

import jwt
from pydantic import Field

from app.api.auth_schemas import Input
from app.core.security import ALGORITHM, ISSUER, signing_key, utc_now
from app.services.planner import options, validate


ChoiceId = Literal["default", "least_change", "balanced", "preferred"]
CHOICES = ("default", "least_change", "balanced", "preferred")
COMPARISON_AUDIENCE = "fitplan-planning-comparison"


def plan_digest(spec, slots):
    document = [spec.model_dump(mode="json"), [slot.model_dump(mode="json") for slot in sorted(slots, key=lambda slot: str(slot.id))]]
    return sha256(json.dumps(document, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def sign_comparison(owner, spec, candidates, settings):
    return jwt.encode({
        "sub": str(owner), "aud": COMPARISON_AUDIENCE, "iss": ISSUER, "jti": uuid4().hex,
        "exp": (utc_now() + timedelta(hours=2)).replace(tzinfo=UTC),
        "plans": {candidate["id"]: plan_digest(spec, candidate["slots"]) for candidate in candidates},
    }, signing_key(settings), algorithm=ALGORITHM)


def check_comparison(owner, spec, slots, choice, settings):
    try:
        claims = jwt.decode(choice.token, signing_key(settings), algorithms=[ALGORITHM],
                            issuer=ISSUER, audience=COMPARISON_AUDIENCE,
                            options={"require": ["sub", "exp", "plans"]})
        return claims["sub"] == str(owner) and claims["plans"].get(choice.id) == plan_digest(spec, slots)
    except (jwt.InvalidTokenError, AttributeError, TypeError, ValueError):
        return False


class CompareDays(Input):
    preferred_days: Annotated[set[Annotated[int, Field(ge=1, le=7)]], Field(max_length=7)] = Field(default_factory=set)


@dataclass
class Individual:
    genes: tuple
    fitness: tuple
    metrics: dict
    rank: int = 0
    distance: float = 0


def dominates(a, b):
    return all(x <= y for x, y in zip(a, b)) and any(x < y for x, y in zip(a, b))


def rank_population(pool):
    """NSGA-II survival ordering, including crowding distance within each front."""
    losses = [0] * len(pool)
    wins = [[] for _ in pool]
    for i, left in enumerate(pool):
        for j in range(i + 1, len(pool)):
            right = pool[j]
            if dominates(left.fitness, right.fitness):
                wins[i].append(j)
                losses[j] += 1
            elif dominates(right.fitness, left.fitness):
                wins[j].append(i)
                losses[i] += 1
    indexes = [i for i, loss in enumerate(losses) if not loss]
    fronts = []
    while indexes:
        next_front = []
        front = [pool[i] for i in indexes]
        for i in indexes:
            pool[i].rank = len(fronts)
            pool[i].distance = 0
            for j in wins[i]:
                losses[j] -= 1
                if not losses[j]:
                    next_front.append(j)
        for objective in range(len(front[0].fitness)):
            ordered = sorted(front, key=lambda item: item.fitness[objective])
            low, high = ordered[0].fitness[objective], ordered[-1].fitness[objective]
            if low == high:
                continue
            ordered[0].distance = ordered[-1].distance = float("inf")
            for i in range(1, len(ordered) - 1):
                ordered[i].distance += (ordered[i + 1].fitness[objective] - ordered[i - 1].fitness[objective]) / (high - low)
        fronts.append(sorted(front, key=lambda item: (-item.distance, item.fitness, item.genes)))
        indexes = next_front
    return fronts


def compare(spec, baseline, preferred_days=(), *, time_limit=.65, seed=47):
    started = perf_counter()
    if not validate(spec, baseline):
        raise ValueError("默认方案已失效，请重新预览")
    baseline = sorted(baseline, key=lambda slot: str(slot.id))
    tasks = {task.id: task for task in spec.tasks}
    # Compare identical workloads. A candidate may not drop optional work to improve a score.
    legal = [list(options(spec, tasks[slot.id])) for slot in baseline]
    by_day = [{day: i for i, (day, _) in enumerate(choices)} for choices in legal]
    base = tuple(indexes[slot.date] for indexes, slot in zip(by_day, baseline))
    old = {slot.id: slot for slot in spec.preferred} if spec.minimize_changes or spec.preferred else {}
    weekly = {}
    monday = spec.goal.start_date - timedelta(days=spec.goal.start_date.weekday())
    while monday <= spec.goal.end_date:
        weekly[monday] = 0
        monday += timedelta(days=7)
    for block in spec.busy:
        monday = block.date - timedelta(days=block.date.weekday())
        if monday in weekly and spec.goal.start_date <= block.date <= spec.goal.end_date:
            weekly[monday] += block.duration

    def slots(genes):
        return [slot.model_copy(update={"date": legal[i][gene][0], "minute": legal[i][gene][1]})
                for i, (slot, gene) in enumerate(zip(baseline, genes))]

    def individual(genes, schedule):
        minutes = weekly.copy()
        hits = moved = days = clock_minutes = 0
        for slot in schedule:
            monday = slot.date - timedelta(days=slot.date.weekday())
            minutes[monday] += tasks[slot.id].workout.durationMin
            hits += slot.date.isoweekday() in preferred_days
            if prior := old.get(slot.id):
                if (prior.date, prior.minute) != (slot.date, slot.minute):
                    moved += 1
                    days += abs((prior.date - slot.date).days)
                    clock_minutes += abs(prior.minute - slot.minute)
        loads = list(minutes.values())
        spread = max(loads) - min(loads)
        metrics = {"weeklyMinutes": loads, "spread": spread, "preferredHits": hits if preferred_days else None,
                   "sessions": len(schedule), "moved": moved if old else None, "shiftDays": days if old else None}
        burden = moved * 20_000_000 + days * 200_000 + clock_minutes
        return Individual(genes, (spread, len(schedule) - hits if preferred_days else 0, burden), metrics)

    def display(item, key, label):
        return {"id": key, "label": label, "metrics": item.metrics, "slots": sorted(slots(item.genes), key=lambda slot: (slot.date, slot.minute))}

    original = individual(base, baseline)
    population = [original]
    seen = {base}
    rng = Random(seed)
    deadline = started + max(0, time_limit)
    expired = False
    for _ in range(12):
        if not baseline or all(len(choices) == 1 for choices in legal):
            break
        children = []
        for _ in range(24):
            if perf_counter() >= deadline:
                expired = True
                break

            def tournament():
                return min(rng.choices(population, k=2), key=lambda item: (item.rank, -item.distance))

            first, second = tournament().genes, tournament().genes
            genes = [a if rng.random() < .65 else b for a, b in zip(first, second)]
            pos = rng.randrange(len(genes))
            if len(genes) > 1 and rng.random() < .42:
                other = rng.randrange(len(genes))
                left_day = legal[pos][genes[pos]][0]
                right_day = legal[other][genes[other]][0]
                if right_day in by_day[pos] and left_day in by_day[other]:
                    genes[pos], genes[other] = by_day[pos][right_day], by_day[other][left_day]
            else:
                genes[pos] = rng.randrange(len(legal[pos]))
            key = tuple(genes)
            if key in seen:
                continue
            seen.add(key)
            schedule = slots(key)
            if validate(spec, schedule):
                children.append(individual(key, schedule))
        fronts = rank_population(population + children)
        population = [item for front in fronts for item in front][:24]
        if expired:
            break
    result = [display(original, "default", "原预览")]
    front = rank_population(population)[0]
    # Reserve the default as a reference. Pick distinct extremes on the non-dominated front.
    used = {original.fitness}
    criteria = [(2, "least_change", "改动更少"), (0, "balanced", "训练更均衡"), (1, "preferred", "更符合偏好")]
    for axis, key, label in criteria:
        best = min(front, key=lambda item: (item.fitness[axis], item.fitness, item.genes))
        if best.fitness[axis] >= original.fitness[axis] or best.fitness in used:
            continue
        result.append(display(best, key, label))
        used.add(best.fitness)
        if len(result) == 3:
            break
    return {"candidates": result, "elapsed_ms": round((perf_counter() - started) * 1000),
            "status": "multiple" if len(result) > 1 else ("fallback" if expired else "single")}
