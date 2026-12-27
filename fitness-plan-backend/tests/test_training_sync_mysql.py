"""Training sync tests against a disposable MySQL database."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from os import environ
from unittest import TestCase, skipUnless
from uuid import uuid4

from fastapi.testclient import TestClient

from registration_fixture import register_user

from app.core.config import Settings
from app.main import create_app


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class SyncTests(TestCase):
    def setUp(self):
        settings = Settings()
        self.assertEqual(settings.app_env, "test")
        self.assertTrue(settings.db_name.startswith("fitplan_test_"))
        self.client = self.enterContext(TestClient(create_app(settings), client=("127.0.0.71", 8000)))
        self.other = self.enterContext(TestClient(create_app(settings), client=("127.0.0.72", 8000)))

    def account(self):
        credentials = {"email": f"sync-{uuid4().hex}@example.com", "password": "fixture-password-2026"}
        self.assertEqual(register_user(self.client, **credentials).status_code, 202)
        return credentials, self.login(self.client, credentials)

    def login(self, client, credentials):
        response = client.post("/auth/login", json=credentials)
        self.assertEqual(response.status_code, 200, response.text if response.status_code != 200 else "")
        return {"Authorization": "Bearer " + response.json()["data"]["access_token"]}

    def push(self, client, headers, key, version, event, *, mutation=None, status=200):
        response = client.post("/sync/mutations", headers=headers, json={
            "mutationId": mutation or uuid4().hex, "key": key, "expectedVersion": version, "event": event,
        })
        self.assertEqual(response.status_code, status, response.text)
        return response.json().get("data")

    def changes(self, client, headers, cursor=0, limit=50):
        response = client.get("/sync/changes", headers=headers, params={"cursor": cursor, "limit": limit})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["data"]

    def test_concurrent_requests_retry_conflict_and_delete(self):
        _, a = self.account()
        b = a  # Two HTTP clients exercise concurrency under the one valid App session.
        self.assertEqual(self.client.get("/sync/changes").status_code, 401)
        key, mutation = "event:fixture", "initial"
        event = {"date": "2026-12-05", "status": "partial", "createdAt": "2026-12-05T01:00:00Z",
                 "completedAt": "2026-12-05T02:00:00Z", "actualDurationSec": 40,
                 "workout": {"id": "workout-fixture", "name": "Fixture", "startTime": "08:00",
                             "durationMin": 15, "items": [
                    {"id": "first", "action": "Squat", "mode": "reps", "sets": 2, "reps": 10,
                     "targetSec": 40, "restSec": 10},
                    {"id": "second", "action": "Plank", "mode": "time", "sets": 2,
                     "targetSec": 25, "restSec": 10},
                 ]}, "actuals": {"first": {"sets": 1, "reps": 9}, "second": {"sets": 1, "seconds": 21}}}
        initial = self.push(self.client, a, key, 0, event, mutation=mutation)
        self.assertEqual(initial, self.push(self.other, b, key, 0, event, mutation=mutation))
        page = self.changes(self.other, b)
        self.assertEqual(len(page["records"]), 1)
        self.assertEqual(page["records"][0]["event"]["actuals"]["second"]["seconds"], 21)
        self.assertEqual(page["records"][0]["cloudId"], initial["record"]["cloudId"])

        update = deepcopy(event)
        update["workout"]["items"].reverse()
        update["workout"]["name"] = "Reordered"
        update["actuals"].pop("first")
        with ThreadPoolExecutor(max_workers=2) as pool:
            calls = [pool.submit(client.post, "/sync/mutations", headers=headers, json={
                "mutationId": uuid4().hex, "key": key, "expectedVersion": 1, "event": update,
            }) for client, headers in ((self.client, a), (self.other, b))]
            results = [job.result() for job in calls]
        self.assertEqual(sorted(response.status_code for response in results), [200, 409])
        winner = next(response.json()["data"]["record"] for response in results if response.status_code == 200)
        self.assertEqual([item["id"] for item in winner["event"]["workout"]["items"]], ["second", "first"])
        self.assertNotIn("first", winner["event"]["actuals"])
        self.push(self.client, a, key, 2, None)
        tombstone = self.changes(self.other, b, page["cursor"])["records"][0]
        self.assertIsNone(tombstone["event"])
        self.assertEqual(tombstone["version"], 3)

        _, outsider = self.account()
        self.assertEqual(self.changes(self.other, outsider)["records"], [])
        self.push(self.other, outsider, key, 3, None, status=409)
        self.push(self.client, a, key, 3, None, mutation=mutation, status=409)

    def test_import_identity_pagination_and_legacy_shape(self):
        _, headers = self.account()
        event = {"date": "2025-04-03", "status": "done", "createdAt": "2025-04-01T04:00:00+08:00",
                 "workout": {"id": "legacy_workout", "name": "Legacy", "startTime": "18:30",
                             "durationMin": 20, "items": []}}
        first = self.push(self.client, headers, "event:ev_original", 0, event)
        duplicate = self.push(self.other, headers, "event:ev_original", 0, event, status=409)
        self.assertEqual(first["record"]["cloudId"], duplicate["record"]["cloudId"])
        self.push(self.client, headers, "event:ev_another", 0, event)
        page = self.changes(self.client, headers, limit=1)
        self.assertTrue(page["hasMore"])
        tail = self.changes(self.client, headers, cursor=page["cursor"], limit=1)
        self.assertFalse(tail["hasMore"])
        self.assertEqual({page["records"][0]["key"], tail["records"][0]["key"]},
                         {"event:ev_original", "event:ev_another"})
