from os import environ
from unittest import TestCase, skipUnless
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import hash_password
from app.main import create_app
from app.core.responses import SuccessResponse
from app.models import User
from test_planner import case


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class GuidedPlanningTests(TestCase):
    def setUp(self):
        settings = Settings()
        assert settings.app_env == "test" and settings.db_name.startswith("fitplan_test_")
        self.client = self.enterContext(TestClient(create_app(settings), client=("127.31.0.40", 8000)))

    def account(self):
        email = f"planning-{uuid4().hex}@example.com"
        password = "fixture-password-2026"
        with Session(self.client.app.state.engine) as db:
            db.add(User(email=email, role="user", password_hash=hash_password(password)))
            db.commit()
        response = self.client.post("/auth/login", json={"email": email, "password": password})
        self.assertEqual(response.status_code, 200)
        return {"Authorization": "Bearer " + response.json()["data"]["access_token"]}

    def test_atomic_plan_replay_pause_and_account_isolation(self):
        owner = self.account()
        other = self.account()
        spec = case()
        preview = self.client.post("/planning/solve", headers=owner, json=spec)
        self.assertEqual(preview.status_code, 200, preview.text)
        slots = preview.json()["data"]["slots"]
        self.assertEqual(len(slots), 2)
        goal_id = str(uuid4())
        body = {"id":str(uuid4()),"cursor":0,"revision":0,"schedule":spec,"slots":slots,"goals":[{
            "id":goal_id,"goal":spec["goal"],"status":"active","tasks":spec["tasks"],
            "eventIds":[s["id"] for s in slots],"messages":[{"role":"user","content":"力量训练"}],
        }],"events":[{
            "mutationId":uuid4().hex,"key":f"event:{s['id']}","expectedVersion":0,"event":{
                "date":s["date"],"createdAt":"2026-12-06T00:00:00Z","status":"pending",
                "workout":{**t["workout"],"startTime":f'{s["minute"]//60:02d}:{s["minute"]%60:02d}'},
        }} for s,t in zip(slots,spec["tasks"])]}
        for _ in range(2):
            response = self.client.post("/planning/apply",headers=owner,json=body)
            self.assertEqual(response.status_code,200,response.text)
        stolen = self.client.get(f"/goals/{goal_id}",headers=other)
        self.assertEqual(stolen.status_code,404)
        page = self.client.get("/sync/changes",headers=owner).json()["data"]
        self.assertEqual(len(page["records"]),2)

        paused = {"id":str(uuid4()),"cursor":page["cursor"],"revision":1,"events":[],"goals":[
            {**body["goals"][0],"status":"paused","pausedOn":"2027-01-02"}
        ]}
        response = self.client.post("/planning/apply",headers=owner,json=paused)
        self.assertEqual(response.status_code,200,response.text)
        existing = page["records"][0]
        altered = self.client.post("/sync/mutations",headers=owner,json={
            "key":existing["key"],"expectedVersion":existing["version"],"mutationId":uuid4().hex,
            "event":{**existing["event"],"status":"done"}})
        self.assertEqual(altered.status_code,409)

        protected = self.client.post(f"/goals/{goal_id}/remove", headers=other, json={})
        self.assertEqual(protected.status_code, 404)
        wrong_entry = self.client.post(f"/goals/{goal_id}/remove", headers=owner, json={})
        self.assertEqual(wrong_entry.status_code, 409)
        removed = self.client.post("/planning/apply", headers=owner, json={
            "id": str(uuid4()), "cursor": page["cursor"], "revision": 2, "events": [], "goals": [],
        })
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertEqual(self.client.get(f"/goals/{goal_id}", headers=owner).status_code, 404)
        self.assertEqual(self.client.get("/goals", headers=owner).json()["data"], [])
        self.assertEqual(self.client.get("/sync/changes", headers=owner).json()["data"]["records"], page["records"])

    def test_remove_manual_goal_is_owner_only(self):
        owner, other = self.account(), self.account()
        created = self.client.post("/goals", headers=owner, json=case()["goal"])
        self.assertEqual(created.status_code, 201, created.text)
        url = f'/goals/{created.json()["data"]["id"]}/remove'
        self.assertEqual(self.client.post(url, headers=other, json={}).status_code, 404)
        removed = self.client.post(url, headers=owner, json={})
        self.assertEqual(removed.status_code, 200, removed.text)
        self.assertEqual(self.client.get("/goals", headers=owner).json()["data"], [])

    def test_replace_snapshot_rolls_back_if_a_training_write_conflicts(self):
        owner = self.account()
        request = {
            "id":str(uuid4()),"cursor":0,"revision":0,"goals":[],
            "sections":{"templates":[{"name":"游客训练"}]},"revisions":{"templates":0},
            "events":[{"mutationId":uuid4().hex,"key":"event:missing","expectedVersion":1,"event":None}],
        }
        failed = self.client.post("/planning/apply",headers=owner,json=request)
        self.assertEqual(failed.status_code,409,failed.text)
        self.assertEqual(self.client.get("/sync/workspace",headers=owner).json()["data"],{})
        request["events"]=[]
        completed=self.client.post("/planning/apply",headers=owner,json=request)
        self.assertEqual(completed.status_code,200,completed.text)
        workspace=self.client.get("/sync/workspace",headers=owner).json()["data"]
        self.assertEqual(workspace["templates"]["payload"],[{"name":"游客训练"}])

    def test_agent_read_loop_does_not_modify_the_workspace(self):
        owner=self.account()
        def result(name):
            return SuccessResponse(data={"choices":[{"message":{"tool_calls":[{"id":"1","type":"function",
                "function":{"name":name,"arguments":"{}"}}]}}]})
        with patch("app.api.planning.ai", side_effect=[result("read_planning_context"),result("read_planning_context")]) as upstream:
            response=self.client.post("/planning/interview",headers=owner,json={
                "messages":[{"role":"user","content":"我想四周练八次"}],"app_version":"2.7.0",
            })
            self.assertEqual(response.status_code,502,response.text)
            self.assertEqual(upstream.call_count,2)
        self.assertFalse(self.client.get("/sync/workspace",headers=owner).json()["data"])
