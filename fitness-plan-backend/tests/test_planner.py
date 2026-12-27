import json
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from ortools.sat.python import cp_model
from pydantic import ValidationError

from app.api.planning import Interview, agent_output, interview
from app.core.responses import SuccessResponse
from app.services.plan_comparison import compare
from app.services.planner_draft import confirmed_goal, draft_tasks
from app.services.planner import Schedule, Slot, solve, validate


def case(optional=False):
    ids = [str(uuid4()), str(uuid4())]
    return {
        "goal": {"title": "力量训练", "start_date": "2027-01-04", "end_date": "2027-01-08",
                 "availability": {"weekdays": [1, 3], "start_time": "19:00", "end_time": "20:00",
                                  "sessions_per_week": 2, "minutes_per_session": 40, "minutes_per_week": 80,
                                  "equipment": "哑铃", "level": "beginner"}},
        "tasks": [{"id": key, "phase": "基础", "workout": {
            "id": f"workout-{i}", "name": "下肢", "startTime": "00:00", "durationMin": 30,
            "items": [{"id": "squat", "action": "哑铃深蹲", "sets": 3, "reps": 8, "mode": "reps",
                       "targetSec": 40, "restSec": 60}]},
                   "group": "legs", "equipment": ["哑铃"], "required": i == 0 or not optional,
                   "prerequisites": ids[:i]} for i,key in enumerate(ids)],
    }


def comparison_case():
    raw = case()
    raw["goal"]["end_date"] = "2027-01-17"
    raw["goal"]["availability"].update(weekdays=[1, 2, 3, 4, 5, 6, 7],
                                      sessions_per_week=4, minutes_per_week=160)
    template = raw["tasks"][0]
    raw["tasks"] = [
        {**template, "id": str(uuid4()), "group": "cardio", "prerequisites": [],
         "workout": {**template["workout"], "name": f"训练 {index + 1}"}}
        for index in range(6)
    ]
    return raw


class ComparisonTests(TestCase):
    def test_same_workload_multiple_feasible_solutions_and_timeout(self):
        spec = Schedule.model_validate({**comparison_case(), "fixed_start": True})
        days = [4, 5, 6, 7, 11, 12]
        baseline = [Slot(id=task.id, date=f"2027-01-{day:02}", minute=1140) for task, day in zip(spec.tasks, days)]
        report = compare(spec, baseline, {5, 6})
        self.assertEqual(report["status"], "multiple")
        self.assertLessEqual(len(report["candidates"]), 3)
        original = report["candidates"][0]
        self.assertTrue(any(row["metrics"]["spread"] < original["metrics"]["spread"] for row in report["candidates"]))
        for row in report["candidates"]:
            self.assertTrue(validate(spec, row["slots"]))
            self.assertEqual({slot.id for slot in row["slots"]}, {task.id for task in spec.tasks})
        self.assertEqual(compare(spec, baseline, time_limit=0)["status"], "fallback")
        with self.assertRaises(ValueError):
            compare(spec, [baseline[0].model_copy(update={"minute": 1200}), *baseline[1:]])

    def test_only_one_feasible_schedule_stays_single(self):
        spec = Schedule.model_validate(case())
        baseline = solve(spec)["slots"]
        self.assertEqual(compare(spec, baseline)["status"], "single")


class SchedulerTests(TestCase):
    def test_real_solver_and_independent_verification(self):
        spec = Schedule.model_validate(case())
        result = solve(spec)
        self.assertEqual(result["status"], "OPTIMAL")
        self.assertTrue(validate(spec, result["slots"]))
        self.assertEqual([str(s.date) for s in result["slots"]], ["2027-01-04", "2027-01-06"])
        tampered = [result["slots"][0], Slot(id=spec.tasks[1].id,date="2027-01-05",minute=1140)]
        self.assertFalse(validate(spec,tampered))

    def test_busy_required_conflict_and_optional_unplaced(self):
        for optional in (False, True):
            raw = case(optional)
            raw["goal"]["availability"]["equipment"] = "哑铃"
            raw["busy"] = [{"date": "2027-01-06", "minute": 1140, "duration": 40}]
            result = solve(Schedule.model_validate(raw))
            self.assertEqual(result["status"], "OPTIMAL" if optional else "INFEASIBLE")
            self.assertEqual(len(result["unscheduled"]), int(optional))

    def test_invalid_graph_and_equipment(self):
        raw = case()
        raw["tasks"][0]["prerequisites"] = [raw["tasks"][1]["id"]]
        with self.assertRaises(ValidationError):
            Schedule.model_validate(raw)
        raw = case()
        raw["goal"]["availability"]["equipment"] = ""
        self.assertEqual(solve(Schedule.model_validate(raw))["status"], "INFEASIBLE")

    def test_status_branches_are_deterministic(self):
        spec = Schedule.model_validate(case())
        actual = cp_model.CpSolver
        for status in (cp_model.UNKNOWN, cp_model.MODEL_INVALID):
            class Stub(actual):
                def solve(self, *args, **kwargs):
                    return status
                def status_name(self, value):
                    return value.name
            with patch("app.services.planner.cp_model.CpSolver", Stub):
                observed = solve(spec, time_limit=0)
                self.assertEqual(observed["raw_status"], status.name)
                self.assertFalse(observed["valid"])
        class Feasible(actual):
            def solve(self, *args, **kwargs):
                super().solve(*args, **kwargs)
                return cp_model.FEASIBLE
            def status_name(self, value):
                return value.name
        with patch("app.services.planner.cp_model.CpSolver", Feasible):
            self.assertEqual(solve(spec)["status"], "FEASIBLE")

    def test_verified_seed_survives_an_optimization_timeout(self):
        raw = case()
        spec = Schedule.model_validate(raw)
        with patch("app.services.planner.cp_model.CpSolver.solve", return_value=cp_model.UNKNOWN):
            result = solve(spec)
        self.assertEqual(result["raw_status"], "UNKNOWN")
        self.assertEqual(result["status"], "FEASIBLE")
        self.assertTrue(validate(spec, result["slots"]))
        self.assertEqual(len(result["slots"]), 2)

    def test_agent_rejects_unknown_tool_payload_and_extra_questions(self):
        for value in ({"operation": "delete"}, {"questions": ["1", "2", "3"]}, {"tasks": 3}):
            with self.assertRaises(Exception) as caught:
                agent_output(value)
            self.assertEqual(caught.exception.status_code, 502)

class ConfirmedDraftTests(TestCase):
    def request(self, count):
        goal = case()["goal"]
        message = f"条件已确认。只返回任务草案；请安排 {count} 次必排训练。条件：{json.dumps(goal)}。已有记录：[]"
        return Interview(messages=[{"role": "user", "content": message}], app_version="2.7.2")

    def row(self):
        return {"phase": "基础训练", "name": "下肢", "minutes": 30, "group": "legs", "equipment": ["哑铃"],
                "required": True, "priority": "medium", "prerequisites": [],
                "items": [{"action": "哑铃深蹲", "mode": "reps", "sets": 2, "reps": 10, "targetSec": 40, "restSec": 60}]}

    def test_confirmed_request_retries_a_truncated_draft_without_tools(self):
        payload = self.request(2)
        invalid = SuccessResponse(data={"choices": [{"finish_reason": "length", "message": {"content": '{"tasks":['}}]})
        corrected = SuccessResponse(data={"choices": [{"finish_reason": "stop", "message": {
            "content": json.dumps({"tasks": [self.row()]})}}]})
        with patch("app.api.planning.ai", side_effect=[invalid, corrected]) as upstream:
            result = interview(payload, None, None, None)
        self.assertEqual(len(json.loads(result.data["text"])["tasks"]), 2)
        self.assertEqual(upstream.call_count, 2)
        self.assertTrue(all(call.args[0].tools is None for call in upstream.call_args_list))

    def test_expands_long_draft_and_keeps_dependencies_in_each_cycle(self):
        count, goal = confirmed_goal(self.request(32).messages[0].content)
        second = {**self.row(), "prerequisites": [0]}
        tasks = draft_tasks(json.dumps({"tasks": [self.row(), second]}), count, goal, 3)
        self.assertEqual(len(tasks), 32)
        self.assertEqual(tasks[-1]["prerequisites"], [30])
        self.assertTrue(all(row["required"] for row in tasks))

    def test_rejects_out_of_range_or_unavailable_exercises(self):
        count, goal = confirmed_goal(self.request(1).messages[0].content)
        row = self.row()
        for invalid in ({**row, "items": [{**row["items"][0], "sets": 21}]},
                        {**row, "equipment": ["杠铃"]},
                        {**row, "prerequisites": [0]},
                        {**row, "required": False}):
            with self.assertRaises(ValueError):
                draft_tasks(json.dumps({"tasks": [invalid]}), count, goal, None)
