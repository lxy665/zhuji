"""Test live operational events and authorized queries on a disposable MySQL schema."""
from datetime import timedelta
from os import environ
from unittest import TestCase, skipUnless
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import hash_password, utc_now
from app.main import create_app
from app.models import OperationEvent, User
from app.services.insights import local_date


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class OperationsTests(TestCase):
    def setUp(self):
        settings = Settings(ai_api_key=SecretStr(""))
        self.assertEqual(settings.app_env, "test")
        self.assertTrue(settings.db_name.startswith("fitplan_test_"))
        self.app = create_app(settings)
        self.client = self.enterContext(TestClient(self.app, client=(f"127.51.{uuid4().int % 246}.2", 8000)))
        self.version = f"ops-{uuid4().hex[:12]}"
        self.owner = self.login("user")
        self.peer = self.login("user")
        self.admin = self.login("admin")
        self.day = local_date(utc_now())

    def login(self, role):
        email = uuid4().hex + "@example.org"
        password = "local-fixture-password"
        with Session(self.app.state.engine) as db, db.begin():
            db.add(User(email=email, role=role, password_hash=hash_password(password)))
        path = "/admin/auth/login" if role == "admin" else "/auth/login"
        reply = self.client.post(path, json={"email": email, "password": password})
        self.assertEqual(reply.status_code, 200, reply.text)
        return {"Authorization": "Bearer " + reply.json()["data"]["access_token"], "X-App-Version": self.version}

    def report(self, **filters):
        response = self.client.get("/admin/operations", headers=self.admin,
                                   params={"version": self.version, **filters})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        return response.json()["data"]

    def test_solver_traces_and_role_protection(self):
        task = str(uuid4())
        payload = {"goal": {"title": "普通训练", "start_date": self.day.isoformat(), "end_date": self.day.isoformat(),
                            "availability": {"weekdays": [self.day.isoweekday()], "start_time": "18:00",
                                             "end_time": "20:00", "sessions_per_week": 1, "minutes_per_session": 30,
                                             "minutes_per_week": 30, "level": "beginner"}},
                   "tasks": [{"id": task, "phase": "基础", "group": "legs",
                              "workout": {"id": task, "name": "深蹲", "startTime": "18:00", "durationMin": 30,
                                          "items": [{"id": "squat", "action": "深蹲", "sets": 3, "reps": 8,
                                                     "mode": "reps", "targetSec": 40, "restSec": 60}]}}], "busy": []}
        outcome = self.client.post("/planning/solve", headers=self.owner, json=payload)
        self.assertEqual(outcome.status_code, 200, outcome.text)
        self.assertTrue(outcome.json()["data"]["valid"])
        for raw, expected in [("UNKNOWN", "timeout"), ("INFEASIBLE", "infeasible"), ("MODEL_INVALID", "failed")]:
            with patch("app.api.planning.solve", return_value={"status": raw, "valid": False, "elapsed": .012}):
                res = self.client.post("/planning/solve", headers=self.owner, json=payload)
            self.assertEqual(res.status_code, 200, res.text)
            rows = self.report(request_id=res.headers["X-Request-ID"])["items"]
            self.assertEqual([(row["outcome"], row["solver_ms"]) for row in rows], [(expected, 12)])
        reads = self.report(area="solver")
        self.assertEqual(reads["total"], 4)
        self.assertEqual(reads["summary"]["solver.initial.feasible"], 1)
        self.assertEqual(self.client.get("/admin/operations", headers=self.owner).status_code, 403)

    def test_challenge_join_replay_and_upstream_failure(self):
        challenge = self.client.post("/challenges", headers=self.owner, json={
            "name": "走路与训练", "start_date": str(self.day), "end_date": str(self.day + timedelta(days=6)),
            "visibility": "public", "target_metric": "sessions", "target": 5,
        })
        self.assertEqual(challenge.status_code, 200, challenge.text)
        cid = challenge.json()["data"]["id"]
        for _ in range(2):
            self.assertEqual(self.client.post(f"/challenges/{cid}/join", headers=self.peer).status_code, 200)
        self.assertEqual(self.client.post(f"/challenges/{cid}/leave", headers=self.peer).status_code, 200)
        report = self.report(area="challenge")
        self.assertEqual(report["summary"], {"challenge.create.success": 1, "challenge.join.success": 1,
                                             "challenge.leave.success": 1})
        self.assertEqual(report["challenge_people"], 2)
        upstream = self.client.post("/app/ai", headers=self.owner, json={
            "app_version": self.version, "messages": [{"role": "user", "content": "不得进入运维记录"}],
        })
        self.assertEqual(upstream.status_code, 503)
        incident = self.report(area="agent", outcome="abnormal")["items"][0]
        self.assertEqual(incident["detail"], "ai_configuration")
        self.assertEqual(incident["request_id"], upstream.headers["X-Request-ID"])
        self.assertNotIn("不得进入运维记录", str(incident))
        self.assertIn("***@", incident["account"])

    def test_date_boundary_uses_beijing_day(self):
        midnight = utc_now().replace(hour=16, minute=0, second=0, microsecond=0)
        with Session(self.app.state.engine) as db, db.begin():
            for instant in (midnight - timedelta(microseconds=1), midnight):
                db.add(OperationEvent(
                    request_id=uuid4().hex, created_at=instant, area="sync", step="write",
                    outcome="conflict", http_status=409, duration_ms=12, app_version=self.version,
                ))
        for day in (midnight.date(), midnight.date() + timedelta(days=1)):
            report = self.report(area="sync", start=str(day), end=str(day))
            self.assertEqual(report["total"], 1)
            self.assertEqual(report["daily"], [{"date": str(day), "counts": {"sync.write.conflict": 1}}])

    def test_plan_drilldown_matches_scheduled_status(self):
        date = "2025-10-02"
        added = self.client.post("/sync/mutations", headers=self.owner, json={
            "mutationId": uuid4().hex, "key": "event:fixture", "expectedVersion": 0,
            "event": {"date": date, "status": "done", "createdAt": date + "T01:00:00Z",
                      "completedAt": date + "T12:00:00Z",
                      "workout": {"id": "fixture", "name": "私密训练内容", "startTime": "08:00",
                                  "durationMin": 20, "items": []}},
        })
        self.assertEqual(added.status_code, 200, added.text)
        params = {"kind": "plans", "start": date, "end": date, "status": "done"}
        path = "/admin/operations/records"
        response = self.client.get(path, headers=self.admin, params=params)
        self.assertEqual(response.status_code, 200, response.text)
        item = response.json()["data"]["items"][0]
        self.assertEqual(item["id"], added.json()["data"]["record"]["cloudId"])
        self.assertIn("***@", item["account"])
        self.assertNotIn("私密训练内容", response.text)
        params["status"] = "overdue"
        self.assertEqual(self.client.get(path, headers=self.admin, params=params).json()["data"]["total"], 0)
        self.assertEqual(self.client.get(path, headers=self.owner, params=params).status_code, 403)
