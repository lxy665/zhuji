from os import environ
import json
from unittest import TestCase, skipUnless
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import hash_password
from app.core.responses import SuccessResponse
from app.main import create_app
from app.models import User


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class EnergyTests(TestCase):
    def setUp(self):
        settings = Settings()
        assert settings.app_env == "test" and settings.db_name.startswith("fitplan_test_")
        self.client = self.enterContext(TestClient(create_app(settings), client=("127.0.0.80", 8000)))

    def account(self):
        email = f"energy-{uuid4().hex}@example.com"
        password = "fixture-password-2026"
        with Session(self.client.app.state.engine) as db:
            db.add(User(email=email, role="user", password_hash=hash_password(password)))
            db.commit()
        response = self.client.post("/auth/login", json={"email": email, "password": password})
        self.assertEqual(response.status_code, 200)
        return {"Authorization": "Bearer " + response.json()["data"]["access_token"]}

    def test_guest_reads_account_fills_and_all_accounts_reuse(self):
        account = self.account()
        other = self.account()
        label = "臂力" + "".join(chr(0x4e00 + int(x, 16)) for x in uuid4().hex[:12])
        guest = "/app/energy/catalog"
        managed = "/app/energy/coefficients"
        request = {"app_version": "2.6.4", "names": ["划船机", label]}
        with patch("app.api.energy.ai") as upstream:
            upstream.return_value = SuccessResponse(data={"choices": [{"message": {"content": json.dumps({
                "codes": [{"name": label, "code": "02054"}, {"name": "划船机", "code": "02068"}],
            })}}]})
            cached_only = self.client.post(guest, json=request)
            self.assertEqual(cached_only.status_code, 200)
            self.assertEqual(cached_only.json()["data"]["coefficients"]["划船机"]["met"], 5.0)
            self.assertEqual(cached_only.json()["data"]["unresolved"], 1)
            upstream.assert_not_called()
            self.assertEqual(self.client.post(managed, json=request).status_code, 401)
            learned = self.client.post(managed, headers=account, json=request)
            self.assertEqual(learned.status_code, 200, learned.text)
            self.assertEqual(learned.json()["data"]["coefficients"][label],
                             {"code": "02054", "met": 3.5, "formula": "active_met_v1"})
            argument = upstream.call_args.args[0]
            self.assertEqual(argument.max_tokens, 384)
            self.assertEqual(json.loads(argument.messages[1]["content"]), [label])
            for url, headers in [(managed, other), (guest, {})]:
                reused = self.client.post(url, json=request, headers=headers)
                self.assertEqual(reused.status_code, 200, reused.text)
                self.assertEqual(reused.json()["data"], learned.json()["data"])
            upstream.assert_called_once()

    def test_guest_can_share_only_known_codes_without_overwriting(self):
        label = "力量活动" + "".join(chr(0x4e00 + int(x, 16)) for x in uuid4().hex[:12])
        url = "/app/energy/contributions"
        self.assertEqual(self.client.post(url, json={"matches":{label:"99999"}}).status_code, 422)
        created = self.client.post(url, json={"matches":{label:"02054","划船机":"02054"}})
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.json()["data"]["coefficients"]["划船机"]["met"], 5.0)
        again = self.client.post("/app/energy/catalog",json={"app_version":"2.6.7","names":[label]})
        self.assertEqual(again.json()["data"]["coefficients"][label]["code"], "02054")

    def test_calorie_snapshot_survives_legacy_plan_edit(self):
        auto = self.account()
        key = "event:" + uuid4().hex
        event = {"date": "2026-12-06", "status": "done", "createdAt": "2026-12-06T00:00:00Z",
                 "workout": {"id": "w-1", "name": "训练", "startTime": "18:00", "durationMin": 15,
                             "items": [{"id": "squat", "action": "深蹲", "mode": "reps", "sets": 2, "reps": 8,
                                        "targetSec": 40, "restSec": 20, "weightKg": 12.5}]},
                 "actuals": {"squat": {"sets": 2, "weightKg": 12.5}},
                 "energyActuals": [{"action": "深蹲", "mode": "reps", "targetSec": 40, "sets": 2,
                                    "reps": 8, "plannedReps": 8, "weightKg": 12.5, "seconds": 75}]}
        def mutate(version):
            return self.client.post("/sync/mutations", headers=auto, json={
                "key": key, "mutationId": uuid4().hex, "expectedVersion": version, "event": event,
            })
        created = mutate(0)
        self.assertEqual(created.status_code, 200, created.text)
        original = created.json()["data"]["record"]["event"]["energyActuals"]
        del event["energyActuals"]
        event["workout"]["items"][0]["action"] = "跳绳"
        renamed = mutate(1)
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(renamed.json()["data"]["record"]["event"]["energyActuals"], original)
