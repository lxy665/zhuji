"""Stage 5 management API tests against a disposable MySQL schema."""

from os import environ
from unittest import TestCase, skipUnless
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from registration_fixture import register_user

from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import hash_password
from app.main import create_app
from app.manage import manage
from app.models import AuthAudit, User


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class AdminReadTests(TestCase):
    def setUp(self):
        settings = Settings()
        self.assertEqual(settings.app_env, "test")
        self.assertTrue(settings.db_name.startswith("fitplan_test_"))
        self.client = self.enterContext(TestClient(create_app(settings), client=("127.0.0.93", 8000)))
        self.engine = build_engine(settings)
        self.addCleanup(self.engine.dispose)

    def login(self, email, password, admin=False):
        path = "/admin/auth/login" if admin else "/auth/login"
        response = self.client.post(path, json={"email": email, "password": password})
        self.assertEqual(response.status_code, 200)
        return {"Authorization": "Bearer " + response.json()["data"]["access_token"]}

    def register(self, admin=False):
        email = f"fixture-{uuid4().hex}@example.com"
        password = "Local-admin-fixture-password"
        if admin:
            manage("create-admin", email, hash_password(password))
        else:
            self.assertEqual(register_user(self.client, email, password).status_code, 202)
        headers = self.login(email, password, admin)
        identity = "/admin/auth/me" if admin else "/users/me"
        account = self.client.get(identity, headers=headers).json()["data"]
        return email, headers, account["id"]

    def test_admin_guard_masking_and_page_boundaries(self):
        email, user, user_id = self.register()
        _, admin, _ = self.register(admin=True)
        for route in ("/admin/users/search", f"/admin/users/{user_id}", "/admin/training",
                      f"/admin/training/{uuid4()}"):
            self.assertEqual(self.client.get(route).status_code, 401)
            self.assertEqual(self.client.get(route, headers=user).status_code, 403)
        page = self.client.get("/admin/users/search", params={"role": "user", "status": "active",
                                   "q": user_id, "page_size": 1, "sort": "email"}, headers=admin)
        self.assertEqual(page.status_code, 200)
        data = page.json()["data"]
        self.assertEqual(data["total"], 1)
        self.assertEqual(data["items"][0]["id"], user_id)
        self.assertEqual(data["items"][0]["email"], "f***@example.com")
        self.assertEqual(self.client.get("/admin/users/search", params={"q": user_id, "page": 2},
                                         headers=admin).json()["data"]["items"], [])
        detail = self.client.get(f"/admin/users/{user_id}", headers=admin)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["data"]["training_count"], 0)
        self.assertNotIn(email, detail.text)
        self.assertNotIn("password_hash", detail.text)
        self.assertNotIn("refresh_digest", detail.text)
        self.assertEqual(self.client.get(f"/admin/users/{uuid4()}", headers=admin).status_code, 404)
        for query in ("page=0", "page_size=101", "sort=password_hash"):
            self.assertEqual(self.client.get(f"/admin/users/search?{query}", headers=admin).status_code, 422)
        with Session(self.engine) as db:
            audit = db.scalar(select(AuthAudit.event).where(AuthAudit.request_id == detail.headers["X-Request-ID"]))
            self.assertEqual(audit, "admin_user_viewed")

    def test_training_filters_details_and_deleted_rows(self):
        email, user, owner = self.register()
        _, admin, _ = self.register(admin=True)
        created = self.client.post("/sync/mutations", headers=user, json={
            "mutationId": "make", "key": "event:admin-fixture", "expectedVersion": 0,
            "event": {
                "date": "2026-12-05", "status": "partial", "createdAt": "2026-12-05T01:00:00Z",
                "actualDurationSec": 75, "completedAt": "2026-12-05T02:00:00Z",
                "workout": {"id": "w1", "name": "Fixture", "startTime": "08:00", "durationMin": 20, "items": [
                    {"id": "i1", "action": "Squat", "mode": "reps", "sets": 3, "reps": 10,
                     "targetSec": 45, "restSec": 25, "note": "PRIVATE_FIXTURE_TEXT"}
                ]}, "actuals": {"i1": {"sets": 2, "reps": 8, "weightKg": 30}},
            },
        })
        self.assertEqual(created.status_code, 200)
        event_id = created.json()["data"]["record"]["cloudId"]
        route = f"/admin/training/{event_id}"
        listing = self.client.get("/admin/training", headers=admin, params={
            "owner_id": owner, "status": "partial", "start": "2026-12-05", "end": "2026-12-05",
        }).json()["data"]
        self.assertEqual(listing["items"][0]["id"], event_id)
        self.assertEqual(listing["total"], 1)
        self.assertEqual(listing["items"][0]["actual_duration_sec"], 75)
        detail = self.client.get(route, headers=admin)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["data"]["movements"][0]["actual"]["reps"], 8)
        for sensitive in ("PRIVATE_FIXTURE_TEXT", email, "client_key", "sync_key"):
            self.assertNotIn(sensitive, detail.text)
        self.assertEqual(self.client.get("/admin/training?start=2026-12-06&end=2026-12-05",
                                         headers=admin).status_code, 422)
        self.assertEqual(self.client.post(route, headers=admin).status_code, 405)
        removed = self.client.post("/sync/mutations", headers=user, json={
            "mutationId": "remove", "key": "event:admin-fixture", "expectedVersion": 1, "event": None,
        })
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(self.client.get(route, headers=admin).status_code, 404)
        self.assertEqual(self.client.get("/admin/training", headers=admin, params={
            "owner_id": owner,
        }).json()["data"]["total"], 0)

    def test_app_users_and_administrators_have_separate_entrypoints(self):
        ordinary, admin = (f"split-{uuid4().hex}@example.com" for _ in range(2))
        password = "Isolated-account-fixture"
        mobile = {"email": ordinary, "password": password}
        desktop = {"email": admin, "password": password}
        self.assertEqual(register_user(self.client, **mobile).status_code, 202)
        with self.assertRaisesRegex(ValueError, "另一个管理员邮箱"):
            manage("create-admin", ordinary, hash_password(password))
        manage("create-admin", admin, hash_password(password))
        self.assertEqual(self.client.post("/auth/login", json=desktop).status_code, 403)
        self.assertEqual(self.client.post("/admin/auth/login", json=mobile).status_code, 403)
        user_login = self.client.post("/auth/login", json=mobile)
        admin_login = self.client.post("/admin/auth/login", json=desktop)
        self.assertEqual((user_login.status_code, admin_login.status_code), (200, 200))
        user_tokens = user_login.json()["data"]
        admin_tokens = admin_login.json()["data"]
        user_headers = {"Authorization": "Bearer " + user_tokens["access_token"]}
        admin_headers = {"Authorization": "Bearer " + admin_tokens["access_token"]}
        self.assertEqual(self.client.get("/admin/auth/me", headers=user_headers).status_code, 403)
        self.assertEqual(self.client.get("/sync/changes", headers=admin_headers).status_code, 403)
        self.assertEqual(self.client.get("/users/me", headers=admin_headers).status_code, 403)
        self.assertEqual(self.client.get("/admin/auth/me", headers=admin_headers).status_code, 200)
        self.assertEqual(self.client.post("/admin/auth/refresh", json={
            "refresh_token": user_tokens["refresh_token"],
        }).status_code, 401)
        refresh = {"refresh_token": admin_tokens["refresh_token"]}
        self.assertEqual(self.client.post("/auth/refresh", json=refresh).status_code, 401)
        self.assertEqual(self.client.post("/auth/logout", json=refresh).status_code, 401)
        renewed = self.client.post("/admin/auth/refresh", json=refresh)
        self.assertEqual(renewed.status_code, 200)
        self.assertEqual(self.client.post("/admin/auth/logout", json={
            "refresh_token": renewed.json()["data"]["refresh_token"],
        }).status_code, 200)
        self.assertEqual(self.client.get("/admin/auth/me", headers=admin_headers).status_code, 401)
