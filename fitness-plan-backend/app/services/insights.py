"""Product metrics for ordinary App accounts and their recorded activity."""

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from statistics import median
from unicodedata import normalize

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session, selectinload

from app.core.security import utc_now
from app.models import ExerciseItem, Goal, OperationEvent, Phase, PlanEvent, PlanSnapshot, ProductEvent, SyncReceipt, Task, TrainingFeedback, User, Workout

LOCAL_OFFSET = timedelta(hours=8)
ACTION_NAMES = {
    "calendar": ("calendar_open",),
    "plans": ("plan_open", "plan_created"),
    "workouts": ("workout_open", "workout_saved"),
    "ai": ("ai_open", "ai_generate", "ai_accepted"),
    "library": ("library_open", "library_changed"),
    "report": ("report_open",),
}
# Specific exercises come first where similar names train different primary groups.
BODY_PARTS = {
    "热身与拉伸": ("拉伸", "热身", "活动度", "泡沫轴", "stretch", "warmup", "mobility", "foamroll"),
    "有氧": ("跑步", "慢跑", "走路", "快走", "骑行", "单车", "跳绳", "椭圆机", "划船机", "游泳",
             "treadmill", "jogging", "cycling", "jumprope", "rower", "swimming"),
    "全身": ("波比", "开合跳", "抓举", "挺举", "高翻", "摆壶铃", "壶铃摆动", "农夫行走",
             "burpee", "jumpingjack", "kettlebellswing", "powerclean", "snatch", "farmerwalk"),
    "核心": ("平板支撑", "卷腹", "仰卧起坐", "死虫", "鸟狗", "登山跑", "俄罗斯转体", "举腿",
             "侧桥", "腹轮", "plank", "crunch", "deadbug", "birddog", "situp", "legraise", "russiantwist"),
    "胸": ("卧推", "俯卧撑", "推胸", "胸推", "夹胸", "胸部飞鸟", "绳索飞鸟", "哑铃飞鸟", "蝴蝶机飞鸟",
           "chestpress", "benchpress", "pushup", "chestfly", "pecdeck"),
    "背": ("划船", "下拉", "引体", "直臂下压", "背部伸展", "拉背", "pullup", "chinup", "latpulldown",
           "straightarmpulldown", "barbellrow", "cablerow", "dumbbellrow"),
    "肩": ("肩推", "推肩", "推举", "侧平举", "前平举", "面拉", "反向飞鸟", "反飞鸟", "耸肩",
           "overheadpress", "shoulderpress", "lateralraise", "facepull", "reversefly", "shrug"),
    "手臂": ("弯举", "臂屈伸", "肱三头", "直杆下压", "绳索下压", "三头下压", "窄距推", "腕弯举",
             "bicepscurl", "hammercurl", "tricep", "pushdown", "wristcurl"),
    "腿": ("深蹲", "硬拉", "腿举", "弓步", "腿屈伸", "提踵", "臀桥", "腿弯举", "臀推", "内收", "外展", "台阶",
           "squat", "deadlift", "legpress", "lunge", "legcurl", "calfraise", "glutebridge", "hipthrust", "adduction", "abduction"),
}


def movement_part(value: str) -> str:
    name = "".join(char for char in normalize("NFKC", value).casefold() if char.isalnum())
    if "窄距卧推" in name or "closegripbenchpress" in name:
        return "手臂"
    if "反向飞鸟" in name or "reversefly" in name:
        return "肩"
    if "卧式腿弯举" in name or "腿弯举" in name:
        return "腿"
    if "飞鸟" in name:
        return "胸"
    return next((part for part, names in BODY_PARTS.items() if any(alias in name for alias in names)), "其他动作")


def local_date(timestamp: datetime) -> date:
    return (timestamp + LOCAL_OFFSET).date()


def date_range(start: date, end: date):
    for step in range((end - start).days + 1):
        yield start + timedelta(days=step)


def actual_date(event: PlanEvent) -> date | None:
    if event.status in {"done", "partial"} and event.completed_at is not None:
        return local_date(event.completed_at)
    return None


def user_selection(scope: str):
    filters = [User.role == "user", User.archived_at.is_(None)]
    if scope == "live":
        filters.append(~User.email.endswith("@members.zhuji.example"))
    elif scope == "demo":
        filters.append(User.email.endswith("@members.zhuji.example"))
    return filters


def groups_of(values, weights=(0, 1, 3, 5)):
    counts = [0] * len(weights)
    for value in values:
        index = max(index for index, limit in enumerate(weights) if value >= limit)
        counts[index] += 1
    return counts


def percentile(values, fraction):
    return sorted(values)[int((len(values) - 1) * fraction)] if values else None


def ordered_count(events, steps):
    progress = {}
    for event in sorted(events, key=lambda row: (row.created_at, row.id)):
        current = progress.get(event.owner_user_id, 0)
        if current < len(steps) and event.name == steps[current]:
            progress[event.owner_user_id] = current + 1
    return [sum(value > index for value in progress.values()) for index in range(len(steps))]


def chart_data(db: Session, start: date, end: date, scope: str, version: str, model: str,
               window: int = 7, suggestion_type: str = "", tasks: str = "") -> dict:
    users = db.scalars(select(User).where(*user_selection(scope))).all()
    identities = {user.id: local_date(user.created_at) for user in users}
    if not identities:
        workouts, signals = [], []
    else:
        owners = select(User.id).where(*user_selection(scope))
        workouts = db.scalars(select(PlanEvent).where(
            PlanEvent.owner_user_id.in_(owners), PlanEvent.deleted_at.is_(None),
        ).options(selectinload(PlanEvent.workout).selectinload(Workout.items).selectinload(ExerciseItem.actual))).all()
        signals = db.scalars(select(ProductEvent).where(ProductEvent.owner_user_id.in_(owners))).all()
    days = list(date_range(start, end))
    as_of = local_date(utc_now())
    span = len(days)
    prior_start = start - timedelta(days=span)
    signup = Counter(identities.values())
    training_days = defaultdict(list)
    selected_ids = select(User.id).where(*user_selection(scope))
    first_plan = dict((owner, local_date(timestamp)) for owner, timestamp in db.execute(
        select(SyncReceipt.owner_user_id, func.min(SyncReceipt.created_at)).where(
            SyncReceipt.owner_user_id.in_(selected_ids),
            func.json_unquote(func.json_extract(SyncReceipt.result, "$.outcome")) == "applied",
            func.json_extract(SyncReceipt.result, "$.record.event.date").is_not(None),
        ).group_by(SyncReceipt.owner_user_id)
    ))
    for signal in signals:
        if signal.name == "first_plan_synced":
            day = local_date(signal.created_at)
            owner = signal.owner_user_id
            first_plan[owner] = min(first_plan.get(owner, day), day)
    done = []
    for event in workouts:
        happened = actual_date(event)
        owner = event.owner_user_id
        if happened is not None and happened <= as_of:
            training_days[owner].append(happened)
            done.append((happened, event))
    earliest = {owner: min(after_signup) for owner, values in training_days.items()
                if (after_signup := [day for day in values if day >= identities[owner]])}
    selected = [(day, event) for day, event in done if start <= day <= end]
    unique_training = Counter(event.owner_user_id for _, event in selected)
    new_users = {owner for owner, joined in identities.items() if start <= joined <= end}
    cohort = {owner: identities[owner] for owner in new_users if identities[owner] + timedelta(days=7) <= as_of}
    starts = {owner for owner, joined in cohort.items() if joined <= first_plan.get(owner, date.max) <= joined + timedelta(days=7)}
    conversion = {owner for owner in starts if first_plan[owner] <= earliest.get(owner, date.max) <= cohort[owner] + timedelta(days=7)}
    delays = [(earliest[owner] - joined).days for owner, joined in cohort.items()
              if owner in earliest and 0 <= (earliest[owner] - joined).days <= 7]
    first_cohort = {owner: day for owner, day in earliest.items() if start <= day <= end}
    retention_eligible = {owner: day for owner, day in first_cohort.items() if day + timedelta(days=7) <= as_of}
    retention = sum(any(0 < (day - first).days <= 7 for day in training_days[owner])
                    for owner, first in retention_eligible.items())
    cohorts = defaultdict(list)
    for owner, first in first_cohort.items():
        cohorts[first - timedelta(days=first.weekday())].append((owner, first))
    retention_grid = []
    for week, members in sorted(cohorts.items()):
        cells = []
        for number in range(1, 5):
            eligible = [(owner, first) for owner, first in members if first + timedelta(days=number * 7) <= as_of]
            active = sum(any((number - 1) * 7 < (day - first).days <= number * 7 for day in training_days[owner])
                         for owner, first in eligible)
            cells.append({"value": active, "total": len(eligible)})
        retention_grid.append({"week": week.isoformat(), "cells": cells})
    recent_events = [row for row in signals if start <= local_date(row.created_at) <= end]
    event_days = defaultdict(list)
    for row in recent_events:
        event_days[local_date(row.created_at)].append(row)
    active_names = {name for names in ACTION_NAMES.values() for name in names if not name.endswith("_open")}
    active_names.add("ai_success")
    version_daily = defaultdict(lambda: defaultdict(set))
    for row in recent_events:
        if row.name == "app_open":
            version_daily[local_date(row.created_at)][row.app_version].add(row.owner_user_id)
    versions = sorted({row.app_version for row in signals if row.app_version != "unknown"})
    periods = []
    for day in days:
        previous = day - timedelta(days=span)
        logged = [event for happened, event in selected if happened == day]
        planned = [event for event in workouts if event.scheduled_date == day]
        durations = [event.actual_duration_sec for event in logged if event.actual_duration_sec is not None]
        periods.append({
            "date": day.isoformat(), "new": signup[day], "previous_new": signup[previous],
            "total": sum(value <= day for value in identities.values()),
            "training": len(logged), "training_users": len({event.owner_user_id for event in logged}),
            "plan_done": sum(event.status == "done" for event in planned),
            "plan_partial": sum(event.status == "partial" for event in planned),
            "plan_skipped": sum(event.status == "skipped" for event in planned),
            "plan_pending": sum(event.status == "pending" and day <= as_of for event in planned),
            "plan_future": sum(event.status == "pending" and day > as_of for event in planned),
            "plan_overdue": sum(event.status == "pending" and day < as_of for event in planned),
            "app_open": len({row.owner_user_id for row in event_days[day] if row.name == "app_open"}),
            "effective": len({row.owner_user_id for row in event_days[day] if row.name in active_names}),
            "version_counts": {key: len(value) for key, value in version_daily[day].items()},
            "duration_median": median(durations) if durations else None,
        })
    moves = defaultdict(lambda: {"users": set(), "sessions": set(), "groups": 0, "planned": 0, "reps": 0,
                                "seconds": 0, "records": set(), "dates": Counter()})
    muscle = Counter()
    weekday = [defaultdict(set) for _ in range(7)]
    duration_samples = []
    has_actions = 0
    personal_best = {}
    for day, event in sorted(done, key=lambda row: (row[0], row[1].completed_at)):
        in_range = start <= day <= end
        rows = event.workout.items if event.workout else []
        actual_rows = [item for item in rows if item.actual is not None and item.deleted_at is None]
        if in_range:
            weekday[day.weekday()][day].add(event.owner_user_id)
            if event.actual_duration_sec is not None:
                duration_samples.append(event.actual_duration_sec)
            has_actions += bool(actual_rows)
        for item in actual_rows:
            actual = item.actual
            name = " ".join(item.action.strip().split())
            if not name:
                continue
            record = moves[name] if in_range else None
            if record is not None:
                record["users"].add(event.owner_user_id)
                record["sessions"].add(event.id)
                record["groups"] += actual.sets
                record["planned"] += item.sets
                record["reps"] += actual.sets * (actual.reps or 0)
                record["seconds"] += (actual.seconds or 0)
                record["dates"][day.isoformat()] += 1
                part = movement_part(name)
                muscle[part] += actual.sets
            for metric, metric_value in (("weight", actual.weight_kg), ("reps", actual.reps), ("time", actual.seconds)):
                if not metric_value:
                    continue
                key = (event.owner_user_id, name, metric)
                high = personal_best.get(key)
                if high is None or metric_value > high:
                    personal_best[key] = metric_value
                    if high is not None and record is not None:
                        record["records"].add(event.owner_user_id)
    movement_stats = sorted(({
        "name": name, "part": movement_part(name),
        "users": len(info["users"]), "sessions": len(info["sessions"]),
        "groups": info["groups"], "planned": info["planned"], "reps": info["reps"], "seconds": info["seconds"],
        "records": len(info["records"]), "dates": dict(info["dates"]),
    } for name, info in moves.items()), key=lambda row: (-row["users"], row["name"]))
    intervals, returned = [], Counter()
    for owner, dates in training_days.items():
        ordered = sorted(set(dates))
        for previous, day in zip(ordered, ordered[1:]):
            if start <= day <= end:
                intervals.append((day - previous).days)
                if (day - previous).days >= 30:
                    returned[day.isoformat()] += 1
    intervals_total = [sum(value == 1 for value in intervals), sum(2 <= value <= 3 for value in intervals),
                       sum(4 <= value <= 7 for value in intervals), sum(value > 7 for value in intervals)]
    requests = [row for row in recent_events if row.name in {"ai_success", "ai_failure"}
                and (not version or row.app_version == version) and (not model or row.model == model)]
    suggestions = defaultdict(set)
    generated_by_subject = {}
    for row in sorted(recent_events, key=lambda event: (event.created_at, event.id)):
        if row.subject and row.name.startswith("ai_"):
            key = (row.owner_user_id, row.subject)
            suggestions[key].add(row.name)
            if row.name == "ai_suggested":
                generated_by_subject[key] = row
    categories = defaultdict(Counter)
    accepted_comparisons = []
    for key, generated in generated_by_subject.items():
        stage = suggestions[key]
        category = generated.category or "other"
        counter = categories[category]
        counter["generated"] += 1
        counter["accepted"] += "ai_accepted" in stage
        counter["ignored"] += "ai_ignored" in stage and "ai_accepted" not in stage
        counter["applied"] += "ai_accepted" in stage and "ai_applied" in stage
        counter["executed"] += stage >= {"ai_accepted", "ai_applied", "ai_executed"}
        current = next((item for item in recent_events if item.name == "ai_accepted" and (item.owner_user_id, item.subject) == key), None)
        if current and (not suggestion_type or category == suggestion_type):
            day = local_date(current.created_at)
            if day + timedelta(days=window) <= as_of:
                before = [item for measured, item in done if item.owner_user_id == key[0] and day - timedelta(days=window) <= measured < day]
                after = [item for measured, item in done if item.owner_user_id == key[0] and day < measured <= day + timedelta(days=window)]
                before_plans = [item for item in workouts if item.owner_user_id == key[0] and day - timedelta(days=window) <= item.scheduled_date < day]
                after_plans = [item for item in workouts if item.owner_user_id == key[0] and day < item.scheduled_date <= day + timedelta(days=window)]
                accepted_comparisons.append((len(before), len(after), sum(item.status == "done" for item in before_plans),
                                             len(before_plans), sum(item.status == "done" for item in after_plans), len(after_plans)))
    totals = sum(categories.values(), Counter())
    all_duration = sum(event.status in {"done", "partial"} for event in workouts if start <= event.scheduled_date <= end)
    def version_key(value):
        return tuple(int(item) for item in value.split(".") if item.isdecimal()), value

    versions.sort(key=version_key)
    current_version = versions[-1] if versions else None
    from app.api.releases import published_versions
    versions = sorted(set(versions).union(published_versions()), key=version_key)
    version_users = defaultdict(set)
    for row in recent_events:
        if row.name == "app_open":
            version_users[row.app_version].add(row.owner_user_id)
    weeks = defaultdict(lambda: {"sessions": 0, "users": set()})
    for logged, event in selected:
        week = logged - timedelta(days=logged.weekday())
        weeks[week]["sessions"] += 1
        weeks[week]["users"].add(event.owner_user_id)
    selected_weeks = sorted({day - timedelta(days=day.weekday()) for day in days})
    prior_plans = []
    for day in days:
        prior_day = day - timedelta(days=span)
        statuses = Counter(event.status for event in workouts if event.scheduled_date == prior_day)
        prior_plans.append([statuses["done"], statuses["partial"], statuses["skipped"], statuses["pending"]])
    first_utc = datetime.combine(start, datetime.min.time()) - LOCAL_OFFSET
    last_utc = datetime.combine(end + timedelta(days=1), datetime.min.time()) - LOCAL_OFFSET
    phase_totals = defaultdict(list)
    for goal, position, planned, remaining in db.execute(
        select(Goal.id, Phase.position, func.count(PlanEvent.id),
               func.sum(case((and_(Task.id.is_not(None),
                                   func.coalesce(PlanEvent.status, "") != "done"), 1), else_=0)))
        .outerjoin(Phase, Phase.goal_id == Goal.id)
        .outerjoin(Task, Task.phase_id == Phase.id)
        .outerjoin(PlanEvent, and_(PlanEvent.goal_task_id == Task.id, PlanEvent.deleted_at.is_(None)))
        .where(Goal.owner_user_id.in_(selected_ids), Goal.created_at >= first_utc, Goal.created_at < last_utc)
        .group_by(Goal.id, Phase.position).order_by(Phase.position)
    ):
        phase_totals[goal].append((planned, remaining))
    stages = [len(phase_totals),
              sum(any(count for count, _ in phases) for phases in phase_totals.values()),
              sum(bool(phases[0][0] and not phases[0][1]) for phases in phase_totals.values()),
              sum(all(count and not remaining for count, remaining in phases) for phases in phase_totals.values())]
    solver_filters = [OperationEvent.created_at >= first_utc, OperationEvent.created_at < last_utc,
                      OperationEvent.owner_id.in_(selected_ids), OperationEvent.solver_status.is_not(None)]
    if tasks:
        solver_filters.append(OperationEvent.task_band == tasks)
    if version:
        solver_filters.append(OperationEvent.app_version == version)
    outcomes = db.execute(select(OperationEvent.solver_status, OperationEvent.solver_ms).where(*solver_filters)).all()
    adjustment_types = defaultdict(Counter)
    for row in recent_events:
        if row.name != "adjustment_started" or row.subject is None:
            continue
        item = adjustment_types[row.category or "other"]
        latest = suggestions[(row.owner_user_id, row.subject)]
        item["started"] += 1
        item["generated"] += "ai_suggested" in latest
        item["accepted"] += "ai_accepted" in latest
    if not version and not model:
        feedback_rows = db.execute(select(TrainingFeedback.kind, PlanSnapshot.payload).join(
            PlanSnapshot, PlanSnapshot.plan_revision_id == TrainingFeedback.id
        ).where(TrainingFeedback.owner_user_id.in_(selected_ids),
                TrainingFeedback.created_at >= first_utc, TrainingFeedback.created_at < last_utc))
        for kind, revision in feedback_rows:
            status = revision.get("view", {}).get("status")
            item = adjustment_types[kind]
            item["started"] += 1
            item["generated"] += status in ("pending", "accepted", "rejected", "undone")
            item["accepted"] += status == "accepted"
    sync_events = [row for row in recent_events if row.name.startswith("sync_") and (not version or row.app_version == version)]
    return {
        "training_weeks": [{"date": week.isoformat(), "training": weeks[week]["sessions"],
                            "training_users": len(weeks[week]["users"])} for week in selected_weeks],
        "previous_plans": prior_plans,
        "planning": {
            "goals": stages,
            "solver": dict(Counter("solver_" + ("error" if status == "failed" else status) for status, _ in outcomes)),
            "solver_latency": [duration for _, duration in outcomes if duration is not None],
            "adjustments": {name: dict(totals) for name, totals in adjustment_types.items()},
        },
        "summary": {"users": len(identities), "new_users": len(new_users), "first_training": len(first_cohort),
                    "training_users": len(unique_training), "training_count": len(selected),
                    "new_delta": len(new_users) - sum(prior_start <= value < start for value in identities.values()),
                    "training_before": sum(prior_start <= day < start for day, _ in done)},
        "days": periods,
        "funnel": [len(cohort), len(starts), len(conversion)],
        "first_delay": [delays.count(0), sum(1 <= value <= 3 for value in delays), sum(4 <= value <= 7 for value in delays), len(cohort) - len(delays)],
        "retention": {"value": retention, "total": len(retention_eligible), "weeks": retention_grid},
        "frequencies": {"all": groups_of([unique_training[owner] for owner in identities], (0, 1, 2, 4)),
                        "new": groups_of([unique_training[owner] for owner in new_users], (0, 1, 2, 4)),
                        "existing": groups_of([unique_training[owner] for owner in identities.keys() - new_users], (0, 1, 2, 4))},
        "returned": dict(returned),
        "product_active": len({row.owner_user_id for row in recent_events if row.name == "app_open"}),
        "effective_active": len({row.owner_user_id for row in recent_events if row.name in active_names}),
        "dau": len({row.owner_user_id for row in signals if row.name == "app_open" and local_date(row.created_at) == end}),
        "wau": len({row.owner_user_id for row in signals if row.name == "app_open" and end - timedelta(days=6) <= local_date(row.created_at) <= end}),
        "mau": len({row.owner_user_id for row in signals if row.name == "app_open" and end - timedelta(days=29) <= local_date(row.created_at) <= end}),
        "feature_usage": {name: [len({row.owner_user_id for row in recent_events if row.name == event}) for event in steps]
                          for name, steps in ACTION_NAMES.items()},
        "path": ordered_count(recent_events, ["app_open", "calendar_open", "workout_open", "workout_saved"]),
        "versions": {"labels": versions, "latest": current_version, "latest_users": len(version_users[current_version]),
                     "total": len(set().union(*version_users.values()))},
        "weekday": [round(sum(map(len, bucket.values())) / max(1, sum(day.weekday() == index for day in days)), 2)
                    for index, bucket in enumerate(weekday)],
        "intervals": intervals_total,
        "duration": {"median": median(duration_samples) if duration_samples else None, "samples": len(duration_samples),
                     "distribution": [sum(value < 1800 for value in duration_samples), sum(1800 <= value <= 3600 for value in duration_samples),
                                      sum(value > 3600 for value in duration_samples)]},
        "data_quality": {"training_events": all_duration, "actual_dates": len(selected),
                         "durations": len(duration_samples), "actions": has_actions},
        "movement": movement_stats,
        "muscles": dict(muscle),
        "training_volume": {key: sum(item[key] for item in movement_stats) for key in ("groups", "reps", "seconds")},
        "ai": {"requests": len(requests), "users": len({row.owner_user_id for row in requests}),
               "success": sum(row.name == "ai_success" for row in requests),
               "errors": dict(Counter(row.category or "unknown" for row in requests if row.name == "ai_failure")),
               "daily": [{"date": day.isoformat(), "requests": sum(local_date(row.created_at) == day for row in requests),
                          "latency_ms": percentile([row.duration_ms for row in requests if row.duration_ms is not None and local_date(row.created_at) == day], .5)}
                         for day in days],
               "latency_p95_ms": percentile([row.duration_ms for row in requests if row.duration_ms is not None], .95),
               "categories": {name: dict(counter) for name, counter in categories.items()},
               "funnel": [totals[key] for key in ("generated", "accepted", "applied", "executed")],
               "ignored": totals["ignored"], "pending": max(0, totals["generated"] - totals["accepted"] - totals["ignored"]),
               "outcomes": [{"date": day.isoformat(), **dict(Counter(row.name for row in event_days[day] if row.name in {"ai_suggested", "ai_accepted", "ai_ignored"}))} for day in days],
               "models": sorted({row.model for row in signals if row.model}),
               "comparison": {"sample": len(accepted_comparisons), "before": sum(item[0] for item in accepted_comparisons),
                              "after": sum(item[1] for item in accepted_comparisons),
                              "complete_before": sum(item[2] for item in accepted_comparisons), "plans_before": sum(item[3] for item in accepted_comparisons),
                              "complete_after": sum(item[4] for item in accepted_comparisons), "plans_after": sum(item[5] for item in accepted_comparisons)},
               },
        "sync": {key: sum(row.name == key for row in sync_events) for key in ("sync_ok", "sync_failed", "sync_conflict")},
        "sync_daily": [{"date": day.isoformat(), **dict(Counter(row.name for row in event_days[day] if row.name.startswith("sync_") and (not version or row.app_version == version)))} for day in days],
    }
