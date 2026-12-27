from datetime import date
import json
from os import environ
from unittest import TestCase, skipUnless
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.responses import SuccessResponse
from app.core.security import hash_password, utc_now
from app.main import create_app
from app.models import User
from app.services.insights import local_date
from test_planner import case, comparison_case


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires an isolated database")
class RollingTests(TestCase):
    def setUp(self):
        settings = Settings()
        assert settings.app_env == "test" and settings.db_name.startswith("fitplan_test_")
        self.app = create_app(settings)
        self.client = self.enterContext(TestClient(self.app, client=("127.66.1.2", 3500)))
        self.enterContext(patch("app.api.replan.local_date", return_value=date(2027, 1, 3)))
        self.app_version = 'compare-' + uuid4().hex[:12]
        self.owner = self.account()
        self.other = self.account()
        self.goal = str(uuid4())
        spec = case()
        a = spec["goal"]["availability"]
        a.update(weekdays=[1, 2, 4, 6], sessions_per_week=4, minutes_per_week=160)
        spec["goal"].update(start_date="2026-12-28", end_date="2027-01-21")
        days = ["2026-12-31", "2027-01-02", "2027-01-04", "2027-01-05", "2027-01-07", "2027-01-21"]
        states = ["done", "skipped", "pending", "pending", "pending", "pending"]
        tasks, events = [], []
        for i, (day, status) in enumerate(zip(days, states)):
            task_id = str(uuid4())
            item = {"id":"squat","action":"哑铃深蹲","sets":3,"reps":8,"mode":"reps","targetSec":40,"restSec":60}
            workout = {"id":task_id,"name":f"腿臀训练 {i+1}","startTime":"19:00","durationMin":30,"items":[item]}
            tasks.append({"id":task_id,"phase":"基础","workout":workout,"group":"core" if i == 3 else "legs","equipment":["哑铃"],"required":True})
            event = {"date":day,"status":status,"createdAt":"2026-12-30T00:00:00Z","workout":workout}
            if i == 0:
                event.update(completedAt="2027-01-03T04:00:00Z", actuals={"squat":{"sets":3,"reps":8}})
            if i == 3:
                event["startedAt"] = "2027-01-02T09:00:00Z"
            events.append({"mutationId":uuid4().hex,"expectedVersion":0,"key":"event:"+task_id,"event":event})
        self.tasks, self.initial = tasks, events
        self.spec = spec
        response = self.client.post("/planning/apply", headers=self.owner, json={"id":str(uuid4()),"cursor":0,"revision":0,
            "goals":[{"id":self.goal,"goal":spec["goal"],"status":"active","tasks":tasks,"eventIds":[t["id"] for t in tasks]}],
            "events": events})
        self.assertEqual(response.status_code, 200, response.text)

    def account(self, role='user'):
        email = uuid4().hex + "@example.com"
        password = "fixture-private-password"
        with Session(self.app.state.engine) as db:
            db.add(User(email=email, role=role, password_hash=hash_password(password)))
            db.commit()
        route = "/admin/auth/login" if role == "admin" else "/auth/login"
        response = self.client.post(route, json={"email":email,"password":password})
        self.assertEqual(response.status_code, 200)
        return {"Authorization": "Bearer "+response.json()["data"]["access_token"], "X-App-Version": self.app_version}

    def test_deleted_calendar_links_do_not_block_goal_removal_or_new_schedule(self):
        initial_goal = {"id": self.goal, "goal": self.spec["goal"], "status": "active",
                        "tasks": self.tasks, "eventIds": [task["id"] for task in self.tasks]}
        def apply_snapshot(goals, events=(), **extra):
            cursor = self.client.get("/sync/changes", headers=self.owner).json()["data"]["cursor"]
            workspace = self.client.get("/sync/workspace", headers=self.owner).json()["data"]
            return self.client.post("/planning/apply", headers=self.owner, json={
                "id": str(uuid4()), "cursor": cursor, "revision": workspace["planning"]["revision"],
                "goals": goals, "events": list(events), **extra,
            })

        old_task_id = str(uuid4())
        old_task = {**self.tasks[-1], "id": old_task_id,
                    "workout": {**self.tasks[-1]["workout"], "id": old_task_id}}
        other_goal = {**initial_goal, "id": str(uuid4()), "tasks": [old_task], "eventIds": [old_task_id]}
        old_key = f"event:{old_task_id}"
        response = apply_snapshot([initial_goal, other_goal], [{
            "key": old_key, "mutationId": uuid4().hex, "expectedVersion": 0,
            "event": {**self.initial[-1]["event"], "workout": old_task["workout"]},
        }])
        self.assertEqual(response.status_code, 200, response.text)

        def delete_calendar_event(key):
            response = self.client.post("/sync/mutations", headers=self.owner, json={
                "key": key, "mutationId": uuid4().hex,
                "expectedVersion": self.calendar()[key]["version"], "event": None,
            })
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["data"]["outcome"], "applied")

        delete_calendar_event(old_key)
        delete_calendar_event(self.initial[2]["key"])
        new_goal = {**other_goal, "id": str(uuid4())}
        unknown = str(uuid4())
        new_goal["eventIds"] = [unknown]
        new_goal["tasks"] = [{**old_task, "id": unknown, "workout": {**old_task["workout"], "id": unknown}}]
        response = apply_snapshot([initial_goal, other_goal, new_goal])
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("目标关联的训练不存在", response.json()["error"]["message"])
        new_task_id = str(uuid4())
        task = {**self.tasks[-1], "id": new_task_id,
                "workout": {**self.tasks[-1]["workout"], "id": new_task_id}}
        new_goal.update(tasks=[task], eventIds=[new_task_id])
        schedule = {"goal": new_goal["goal"], "tasks": [task], "fixed_start": False}
        slots = [{"id": new_task_id, "date": "2027-01-18", "minute": 19 * 60}]
        event = {**self.initial[-1]["event"], "date": "2027-01-18", "workout": task["workout"]}
        response = apply_snapshot([initial_goal, other_goal, new_goal], [{
            "key": f"event:{new_task_id}", "mutationId": uuid4().hex, "expectedVersion": 0, "event": event,
        }], schedule=schedule, slots=slots)
        self.assertEqual(response.status_code, 200, response.text)
        saved = self.client.get("/sync/workspace", headers=self.owner).json()["data"]["planning"]["payload"]
        self.assertEqual({row["id"]: row["eventIds"] for row in saved}, {
            initial_goal["id"]: [task_id for task_id in initial_goal["eventIds"] if task_id != self.tasks[2]["id"]],
            other_goal["id"]: [], new_goal["id"]: [new_task_id],
        })
        self.assertIsNone(self.calendar()[old_key]["event"])
        self.assertIsNotNone(self.calendar()[f"event:{new_task_id}"]["event"])
        delete_calendar_event(f"event:{new_task_id}")
        response = apply_snapshot([other_goal | {"eventIds": []}, new_goal])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.calendar()[self.initial[0]["key"]]["event"]["status"], "done")
        saved = self.client.get("/sync/workspace", headers=self.owner).json()["data"]["planning"]["payload"]
        self.assertEqual({row["id"]: row["eventIds"] for row in saved},
                         {other_goal["id"]: [], new_goal["id"]: []})

    def comparison_stats(self):
        day = str(local_date(utc_now()))
        stats = self.client.get("/admin/operations/plan-comparisons", headers=self.account("admin"),
                                params={"version": self.app_version, "start": day, "end": day})
        self.assertEqual(stats.status_code, 200, stats.text)
        return {row["area"]: row for row in stats.json()["data"]["items"]}

    def view(self, kind, **extra):
        payload = {"id":str(uuid4()),"goal_id":self.goal,"kind":kind,**extra}
        response = self.client.post("/planning/replan/preview", headers=self.owner, json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["data"], payload

    def calendar(self):
        response = self.client.get("/sync/changes", headers=self.owner)
        self.assertEqual(response.status_code, 200, response.text)
        return {row["key"]:row for row in response.json()["data"]["records"]}

    def decide(self, view, action, headers=None):
        return self.client.post(f"/planning/replan/{self.goal}/{view['id']}/{action}",
                                headers=headers or self.owner, json={})

    def test_fatigue_preview_accept_retry_and_undo_with_actual_history_frozen(self):
        original = self.calendar()
        view, payload = self.view("fatigue", notes="腿有些累")
        self.assertEqual(view["status"], "pending", view)
        self.assertEqual(view["first"], "2027-01-04")
        self.assertEqual(view["last"], "2027-01-17")
        self.assertEqual(view["evidence"]["days"], [{"date":"2026-12-31","sets":3,"groups":["legs"]}])
        self.assertEqual(self.calendar(), original)
        repeated = self.client.post("/planning/replan/preview", headers=self.owner, json=payload)
        self.assertEqual(repeated.json()["data"]["id"], view["id"])
        self.assertEqual(self.decide(view, "accept", self.other).status_code,404)
        self.assertEqual(self.client.get(f"/planning/replan/{self.goal}",headers=self.other).status_code,404)
        accepted = self.decide(view,"accept")
        self.assertEqual(accepted.status_code,200,accepted.text)
        current = self.calendar()
        self.assertEqual(self.decide(view,"accept").status_code,200)
        self.assertEqual(self.calendar(),current)
        for i in (0,1,3,5):
            key = self.initial[i]["key"]
            self.assertEqual(current[key],original[key])
        self.assertTrue(any(x["after"]["sets"] < x["before"]["sets"] for x in view["changes"]))
        undone = self.decide(view, "undo")
        self.assertEqual(undone.status_code,200,undone.text)
        self.assertEqual([x["action"] for x in undone.json()["data"]["actions"]],["accept","undo"])
        restored = self.calendar()
        self.assertEqual({k:v["event"] for k,v in restored.items()},{k:v["event"] for k,v in original.items()})

    def test_choose_alternative_once_and_undo_under_owner_scope(self):
        before = self.calendar()
        view, _ = self.view("fatigue")
        root = f"/planning/replan/{self.goal}/{view['id']}"
        self.assertEqual(self.client.post(root + "/compare", headers=self.other, json={}).status_code, 404)
        first = self.client.post(root + "/compare", headers=self.owner, json={"preferred_days": [2, 6]})
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.post(root + "/compare", headers=self.owner, json={"preferred_days": [2, 6]})
        self.assertEqual(second.status_code, 200, second.text)
        report = second.json()["data"]
        candidate = next((value for value in report["candidates"] if value["id"] != "default" and value["actionable"]), None)
        self.assertIsNotNone(candidate, report)
        self.assertEqual(self.calendar(), before)
        selection = {"candidate_id": candidate["id"], "candidate_token": report["token"]}
        stale = {**selection, "candidate_token": first.json()["data"]["token"]}
        self.assertEqual(self.client.post(root + "/accept", headers=self.owner, json=stale).status_code, 409)
        accepted = self.client.post(root + "/accept", headers=self.owner, json=selection)
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertEqual(accepted.json()["data"]["changes"], candidate["changes"])
        after = self.calendar()
        self.assertEqual(self.client.post(root + "/accept", headers=self.owner, json=selection).status_code, 200)
        self.assertEqual(self.calendar(), after)
        stats = self.comparison_stats()["replan"]
        self.assertEqual(stats["choices"][candidate["id"]], 1)
        self.assertEqual(stats["multiple"], 2)
        self.assertEqual(self.decide(view, "undo").status_code, 200)
        self.assertEqual({k:v["event"] for k,v in before.items()}, {k:v["event"] for k,v in self.calendar().items()})

    def test_initial_alternative_validates_and_applies_as_a_single_goal(self):
        spec = comparison_case()
        solved = self.client.post("/planning/solve", headers=self.other, json=spec)
        self.assertEqual(solved.status_code, 200, solved.text)
        baseline = solved.json()["data"]["slots"]
        compared = self.client.post("/planning/compare", headers=self.other, json={
            "schedule": spec, "baseline": baseline, "preferred_days": [5, 6]})
        self.assertEqual(compared.status_code, 200, compared.text)
        report = compared.json()["data"]
        alternative = next((row for row in report["candidates"] if row["id"] != "default"), None)
        self.assertIsNotNone(alternative, report)
        self.assertEqual(self.client.get("/sync/changes", headers=self.other).json()["data"]["records"], [])
        index = {task["id"]: task for task in spec["tasks"]}
        mutations = []
        for slot in alternative["slots"]:
            hour, minute = divmod(slot["minute"], 60)
            mutations.append({"key": "event:" + slot["id"], "expectedVersion": 0, "mutationId": uuid4().hex,
                "event": {"date": slot["date"], "status": "pending", "createdAt": "2027-01-03T00:00:00Z",
                          "workout": {**index[slot["id"]]["workout"], "startTime": f"{hour:02}:{minute:02}"}}})
        payload = {"id": str(uuid4()), "cursor": 0, "revision": 0,
                   "goals": [{"id": str(uuid4()), "goal": spec["goal"], "status": "active", "tasks": spec["tasks"], "eventIds": list(index)}],
                   "schedule": spec, "slots": alternative["slots"], "events": mutations,
                   "comparison_choice": {"id": alternative["id"], "token": report["token"]}}
        forged = {**payload, "comparison_choice": {"id": "default", "token": report["token"]}}
        self.assertEqual(self.client.post("/planning/apply", headers=self.other, json=forged).status_code, 409)
        first = self.client.post("/planning/apply", headers=self.other, json=payload)
        self.assertEqual(first.status_code, 200, first.text)
        repeated = self.client.post("/planning/apply", headers=self.other, json=payload)
        self.assertEqual(repeated.json(), first.json())
        stats = self.comparison_stats()["solver"]
        self.assertEqual((stats["requests"], stats["multiple"], stats["choices"][alternative["id"]]), (1, 1, 1))
        self.assertIsNotNone(stats["median_ms"])
        records = self.client.get("/sync/changes", headers=self.other).json()["data"]["records"]
        self.assertEqual({row["key"]: row["event"]["date"] for row in records},
                         {"event:" + s["id"]: s["date"] for s in alternative["slots"]})

    def test_missed_reject_and_calendar_conflict_keep_old_plan(self):
        missed, _ = self.view("missed",event_id=self.tasks[1]["id"])
        self.assertEqual(missed["status"],"pending",missed)
        self.assertTrue(any(change["before"] is None for change in missed["changes"]))
        before = self.calendar()
        self.assertEqual(self.decide(missed, "reject").status_code,200)
        self.assertEqual(self.calendar(),before)
        proposal,_ = self.view("fatigue")
        key = self.initial[-1]["key"]
        current = before[key]
        event = current["event"]
        event["workout"]["name"]="另一台设备修改"
        changed = self.client.post("/sync/mutations",headers=self.owner,json={"key":key,"mutationId":uuid4().hex,
            "expectedVersion":current["version"],"event":event})
        self.assertEqual(changed.status_code,200,changed.text)
        self.assertEqual(self.decide(proposal,"accept").status_code,409)
        self.assertEqual(self.calendar()[key]["event"]["workout"]["name"],"另一台设备修改")

    def test_time_window_and_unsolved_outcome(self):
        current = self.calendar()
        availability = dict(self.spec["goal"]["availability"], start_time="20:00", end_time="21:00")
        adjusted,_ = self.view("availability", availability=availability)
        self.assertEqual(adjusted["status"],"pending",adjusted)
        self.assertTrue(all(row["after"]["time"]=="20:00" for row in adjusted["changes"]))
        with patch("app.api.replan.solve", return_value={"raw_status":"UNKNOWN","status":"UNKNOWN","valid":False}):
            failed,_ = self.view("fatigue")
        self.assertEqual(failed["status"],"timeout")
        self.assertEqual(self.calendar(),current)

    def test_undo_chain_preserves_all_versions_when_only_the_older_step_conflicts(self):
        before = self.calendar()
        first, _ = self.view("availability", availability=dict(self.spec["goal"]["availability"],
                                                               start_time="20:00", end_time="21:00"))
        self.assertEqual(self.decide(first, "accept").status_code, 200)
        second, _ = self.view("fatigue")
        self.assertEqual(self.decide(second, "accept").status_code, 200)
        block_key = "event:" + str(uuid4())
        event = before[self.initial[2]["key"]]["event"]
        event["workout"] = {**event["workout"], "id": uuid4().hex, "name": "已有训练挡住原时段"}
        blocked = self.client.post("/sync/mutations", headers=self.owner, json={
            "key": block_key, "mutationId": uuid4().hex, "expectedVersion": 0, "event": event,
        })
        self.assertEqual(blocked.status_code, 200, blocked.text)
        protected = self.calendar()
        denied = self.decide(first, "undo")
        self.assertEqual(denied.status_code, 409, denied.text)
        self.assertIn("已有训练挡住原时段", denied.json()["error"]["message"])
        self.assertIn("版本 1", denied.json()["error"]["message"])
        self.assertEqual(self.calendar(), protected)
        history = self.client.get(f"/planning/replan/{self.goal}", headers=self.owner).json()["data"]["items"]
        self.assertEqual([r["status"] for r in history], ["accepted", "accepted"])

    def test_undo_chain_returns_all_affected_versions_and_restores_calendar(self):
        before = self.calendar()
        first, _ = self.view("availability", availability=dict(self.spec["goal"]["availability"],
                                                               start_time="20:00", end_time="21:00"))
        self.assertEqual(self.decide(first, "accept").status_code, 200)
        second, _ = self.view("fatigue")
        self.assertEqual(self.decide(second, "accept").status_code, 200)
        undone = self.decide(first, "undo")
        self.assertEqual(undone.status_code, 200, undone.text)
        self.assertEqual(undone.json()["data"]["undone_ids"], [second["id"], first["id"]])
        self.assertEqual(self.decide(first, "undo").json(), undone.json())
        self.assertEqual({k:v["event"] for k,v in self.calendar().items()}, {k:v["event"] for k,v in before.items()})
        history = self.client.get(f"/planning/replan/{self.goal}", headers=self.owner).json()["data"]["items"]
        self.assertEqual([r["status"] for r in history], ["undone", "undone"])

    def test_confirmed_ai_plan_then_real_training_sync_and_feedback(self):
        goal_id = str(uuid4())
        condition = case()["goal"]
        condition["availability"]["weekdays"] = [1, 4]
        draft = {"phase": "基础", "name": "腿臀训练", "minutes": 30, "group": "legs", "equipment": ["哑铃"],
                 "required": True, "priority": "medium", "prerequisites": [],
                 "items": [{"action": "哑铃深蹲", "mode": "reps", "sets": 3, "reps": 8, "targetSec": 40, "restSec": 60}]}
        answer = SuccessResponse(data={"choices": [{"finish_reason": "stop", "message": {
            "content": json.dumps({"tasks": [draft, draft]})}}]})
        message = "条件已确认。只返回任务草案；请安排 2 次必排训练。条件：" + json.dumps(condition) + "。已有记录：[]"
        with patch("app.api.planning.ai", return_value=answer):
            drafted = self.client.post("/planning/interview", headers=self.other,
                json={"app_version":"2.8.0","messages":[{"role":"user","content":message}]})
        self.assertEqual(drafted.status_code,200,drafted.text)
        drafts = json.loads(drafted.json()["data"]["text"])["tasks"]
        tasks = []
        for row in drafts:
            identifier = str(uuid4())
            tasks.append({"id":identifier,"phase":row["phase"],"group":row["group"],"equipment":row["equipment"],
                          "required":True,"priority":row["priority"],"workout":{
                              "id":identifier,"name":row["name"],"startTime":"00:00","durationMin":row["minutes"],
                              "items":[{"id":"squat",**row["items"][0]}]}})
        spec = {"goal": condition, "tasks": tasks}
        solved = self.client.post("/planning/solve", headers=self.other, json=spec)
        self.assertEqual(solved.status_code,200,solved.text)
        slots = solved.json()["data"]["slots"]
        self.assertEqual(len(slots),2,solved.text)
        task_by_id = {task["id"]:task for task in tasks}
        event_mutations=[]
        for slot in slots:
            h,m = divmod(slot["minute"],60)
            event_mutations.append({"key":"event:"+slot["id"],"expectedVersion":0,"mutationId":uuid4().hex,
                "event":{"date":slot["date"],"status":"pending","createdAt":"2027-01-03T00:00:00Z",
                         "workout":{**task_by_id[slot["id"]]["workout"],"startTime":f"{h:02d}:{m:02d}"}}})
        response=self.client.post("/planning/apply",headers=self.other,json={"id":str(uuid4()),"cursor":0,"revision":0,
            "goals":[{"id":goal_id,"goal":condition,"status":"active","tasks":tasks,"eventIds":list(task_by_id)}],
            "schedule":spec,"slots":slots,"events":event_mutations})
        self.assertEqual(response.status_code,200,response.text)
        completed = {**event_mutations[0]["event"],"status":"done","completedAt":"2027-01-04T12:30:00Z",
                     "actuals":{"squat":{"sets":3,"reps":8}}}
        result=self.client.post("/sync/mutations",headers=self.other,json={"key":event_mutations[0]["key"],
            "expectedVersion":1,"mutationId":uuid4().hex,"event":completed})
        self.assertEqual(result.status_code,200,result.text)
        with patch("app.api.replan.local_date",return_value=date(2027,1,5)):
            preview=self.client.post("/planning/replan/preview",headers=self.other,json={
                "id":str(uuid4()),"goal_id":goal_id,"kind":"fatigue","event_id":slots[0]["id"]})
        self.assertEqual(preview.status_code,200,preview.text)
        view=preview.json()["data"]
        self.assertEqual(view["status"],"pending",view)
        self.assertEqual(view["evidence"]["recent_sets"],3)
        self.assertEqual(view["changes"][0]["after"]["sets"],2)

class RollingPreviewConditions(TestCase):
    def test_window_directions_and_boundary(self):
        from types import SimpleNamespace
        from app.api.replan import FeedbackInput, Guided, build_proposal

        spec = case()
        target = Guided.model_validate({"id": str(uuid4()), "status": "active", "goal": spec["goal"],
                                        "tasks": spec["tasks"], "eventIds": []})
        section = SimpleNamespace(payload=[target.model_dump(mode="json")])
        payload = FeedbackInput(id=uuid4(), goal_id=target.id, kind="fatigue")
        future, _ = build_proposal(payload, target, section, {}, date(2026, 12, 20))
        self.assertEqual(future["issue"], "before_window")
        self.assertIn("2026年12月21日", future["message"])
        boundary, _ = build_proposal(payload, target, section, {}, date(2026, 12, 21))
        self.assertEqual(boundary["issue"], "no_pending")
        expired, _ = build_proposal(payload, target, section, {}, date(2027, 1, 8))
        self.assertEqual(expired["issue"], "past_deadline")

    def test_five_feedback_paths_preserve_historical_training(self):
        from types import SimpleNamespace
        from app.api.replan import FeedbackInput, Guided, build_proposal
        from app.api.sync_schemas import Event

        spec = case()
        goal = spec["goal"]
        goal.update(start_date="2026-12-21", end_date="2027-01-21")
        goal["availability"].update(weekdays=list(range(1,8)), sessions_per_week=7, minutes_per_week=280)
        tasks = spec["tasks"]
        for task in tasks:
            task["workout"]["startTime"] = "19:00"
            task["prerequisites"] = []
        target = Guided.model_validate({"id":str(uuid4()), "status":"active", "goal":goal,
                                        "tasks":tasks, "eventIds":[t["id"] for t in tasks]})
        section = SimpleNamespace(payload=[target.model_dump(mode="json")])
        history_key = f"event:{tasks[0]['id']}"
        future_key = f"event:{tasks[1]['id']}"
        today = date(2027,1,3)
        for kind in ("missed","partial","fatigue","availability","deadline"):
            with self.subTest(kind=kind):
                status = "skipped" if kind == "missed" else "partial"
                history = Event(date="2027-01-01", status=status, workout=tasks[0]["workout"],
                                createdAt="2026-12-23T00:00:00Z")
                pending = Event(date="2027-01-05",status="pending", workout=tasks[1]["workout"],
                                createdAt="2026-12-23T00:00:00Z")
                data = {history_key:(None,SimpleNamespace(event=history)),future_key:(None,SimpleNamespace(event=pending))}
                fields = {}
                if kind in ("missed","partial"):
                    fields["event_id"] = tasks[0]["id"]
                if kind == "availability":
                    fields["availability"] = dict(goal["availability"],start_time="20:00",end_time="22:00")
                if kind == "deadline":
                    fields["deadline"] = "2027-01-25"
                view, result = build_proposal(FeedbackInput(id=uuid4(),goal_id=target.id,kind=kind,**fields),
                                              target,section,data,today)
                self.assertEqual(view["status"],"no_change" if kind == "partial" else "pending",view)
                self.assertNotIn(history_key,result.get("after",{}))
                if kind == "availability":
                    self.assertEqual(view["changes"][0]["after"]["time"],"20:00")
                if kind == "fatigue":
                    self.assertEqual(view["changes"][0]["after"]["sets"],2)
                if kind == "missed":
                    self.assertTrue(any(row["before"] is None for row in view["changes"]))
                if kind == "deadline":
                    self.assertEqual(result["updated_goal"]["goal"]["end_date"],"2027-01-25")

    def test_shortening_deadline_moves_future_training_inside_window(self):
        from types import SimpleNamespace
        from app.api.replan import FeedbackInput, Guided, build_proposal
        from app.api.sync_schemas import Event

        spec = case()
        task = spec["tasks"][0]
        task["workout"]["startTime"] = "19:00"
        spec["goal"]["availability"]["weekdays"] = [1, 3, 5]
        target = Guided.model_validate({"id": str(uuid4()), "status": "active", "goal": spec["goal"],
                                        "tasks": [task], "eventIds": [task["id"]]})
        section = SimpleNamespace(payload=[target.model_dump(mode="json")])
        payload = FeedbackInput(id=uuid4(), goal_id=target.id, kind="deadline", deadline="2027-01-06")
        event = Event(date="2027-01-08", status="pending", workout=task["workout"],
                      createdAt="2027-01-02T00:00:00Z")
        key = "event:" + task["id"]
        result, _ = build_proposal(payload, target, section, {key: (None, SimpleNamespace(event=event))}, date(2027,1,3))
        self.assertEqual(result["status"], "pending")
        self.assertNotEqual(result["changes"][0]["before"]["date"], result["changes"][0]["after"]["date"])
        started = event.model_copy(update={"startedAt": event.createdAt})
        blocked, _ = build_proposal(payload, target, section, {key: (None, SimpleNamespace(event=started))}, date(2027,1,3))
        self.assertEqual(blocked["issue"], "fixed_sessions")

    def test_fatigue_and_partial_use_same_muscle_actual_volume_and_spacing(self):
        from types import SimpleNamespace
        from app.api.replan import FeedbackInput, Guided, build_proposal
        from app.api.sync_schemas import Event

        today = date(2027, 1, 10)
        spec = case()
        spec["goal"].update(start_date="2027-01-01", end_date="2027-01-24")
        spec["goal"]["availability"].update(weekdays=list(range(1, 8)), sessions_per_week=7, minutes_per_week=280)
        future = spec["tasks"][0]
        future["workout"]["startTime"] = "19:00"
        future["workout"]["items"][0]["sets"] = 4
        created = "2027-01-01T00:00:00Z"

        def compare(history, kind="fatigue"):
            tasks = [future]
            event = Event(date="2027-01-12", status="pending", workout=future["workout"], createdAt=created)
            data = {f"event:{future['id']}": (None, SimpleNamespace(event=event))}
            for i, (day, sets, group) in enumerate(history):
                task = dict(future, id=str(uuid4()), group=group)
                tasks.append(task)
                event = Event(date=day, status="partial" if i == len(history)-1 else "done",
                              workout=task["workout"], createdAt=created, actuals={"squat":{"sets":sets}})
                data[f"event:{task['id']}"] = (None, SimpleNamespace(event=event))
            target = Guided.model_validate({"id":str(uuid4()), "status":"active", "goal":spec["goal"],
                                            "tasks":tasks, "eventIds":[task["id"] for task in tasks]})
            section = SimpleNamespace(payload=[target.model_dump(mode="json")])
            result, _ = build_proposal(FeedbackInput(id=uuid4(), goal_id=target.id, kind=kind,
                                                    event_id=tasks[-1]["id"]), target, section, data, today)
            return result

        baseline = [("2027-01-02", 6, "legs")]
        heavy = baseline + [("2027-01-08", 5, "legs"), ("2027-01-09", 5, "legs")]
        light = baseline + [("2027-01-08", 2, "legs"), ("2027-01-09", 2, "legs")]
        self.assertEqual(compare(light)["changes"][0]["after"]["sets"], 3)
        stronger = compare(heavy)
        self.assertEqual(stronger["changes"][0]["after"]["sets"], 2)
        self.assertIn("实做 10 组，前 7 天为 6 组", stronger["reason"])
        self.assertEqual(compare(heavy, "partial")["changes"][0]["after"]["sets"], 3)
        separated = baseline + [("2027-01-07", 5, "legs"), ("2027-01-09", 5, "legs")]
        self.assertEqual(compare(separated, "partial")["status"], "no_change")
        same_day = compare(baseline + [("2027-01-09", 5, "legs")] * 2, "partial")
        self.assertEqual(same_day["evidence"]["recent_sets"], 10)
        self.assertEqual(len(same_day["evidence"]["days"]), 2)
        self.assertEqual(same_day["status"], "no_change")
        self.assertEqual(compare(heavy[1:], "partial")["status"], "no_change")
        other_group = baseline + [("2027-01-08", 5, "legs"), ("2027-01-09", 25, "pull")]
        self.assertEqual(compare(other_group, "partial")["status"], "no_change")
