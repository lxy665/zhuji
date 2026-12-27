"""Account lifecycle and browser authentication regression tests."""

from os import environ
from unittest import TestCase, skipUnless
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import digest_token, hash_password, utc_now
from app.main import create_app
from app.manage import manage
from app.models import EmailPolicy
from registration_fixture import register_user, request_code

PASSWORD = "Fixture-private-password"


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class LifecycleTests(TestCase):
    def setUp(self):
        settings = Settings()
        assert settings.app_env == "test" and settings.db_name.startswith("fitplan_test_")
        self.app = create_app(settings)
        client_ip = "127." + ".".join(str(part) for part in uuid4().bytes[:3])
        self.client = self.enterContext(TestClient(self.app, client=(client_ip, 1900), root_path="/api"))
        self.email = uuid4().hex + "@example.com"
        self.admin = uuid4().hex + "@example.com"
        self.signup_code = request_code(self.client, self.email)
        self.assertEqual(self.client.post("/auth/register", json={"email": self.email, "password": PASSWORD, "code": self.signup_code}).status_code, 202)
        manage("create-admin", self.admin, hash_password(PASSWORD))

    def login(self, email, role="user"):
        route = "/auth/login" if role == "user" else "/admin/auth/login"
        reply = self.client.post(route, json={"email": email, "password": PASSWORD})
        self.assertEqual(reply.status_code, 200, reply.text)
        return reply.json()["data"]

    def headers(self, email, role="user"):
        return {"Authorization": "Bearer " + self.login(email, role)["access_token"]}

    def code(self, email, purpose="login"):
        settings = self.app.state.settings
        with (patch.object(settings, "smtp_username", "sender@example.com"),
              patch.object(settings, "smtp_password", SecretStr("mail-fixture-secret")),
              patch("app.services.registration.deliver") as sent):
            result = self.client.post(f"/auth/{purpose}/code", json={"email": email})
            self.assertEqual(result.status_code, 202, result.text)
            return sent.call_args.args[2] if sent.called else None

    def test_email_login_code_is_single_use_login_only_and_excludes_admins(self):
        signup_code = self.signup_code
        bad = self.client.post("/auth/login/verify", json={"email":self.email, "code":signup_code})
        self.assertEqual(bad.status_code, 400)
        self.assertIsNone(self.code(self.admin))
        login_code = self.code(self.email)
        self.assertIsNotNone(login_code)
        reply = self.client.post("/auth/login/verify", json={"email": self.email, "code": login_code})
        self.assertEqual(reply.status_code, 200, reply.text)
        replay = self.client.post("/auth/login/verify", json={"email": self.email, "code": login_code})
        self.assertEqual(replay.status_code, 400)

    def test_forgot_password_resets_only_the_verified_app_account(self):
        active = self.login(self.email)
        with patch("app.services.registration.randbelow", side_effect=[106381, 640272]):
            login_code = self.code(self.email)
            reset_code = self.code(self.email, "password-reset")
        self.assertIsNotNone(reset_code)
        self.assertIsNone(self.code(self.admin, "password-reset"))
        self.assertIsNone(self.code(uuid4().hex + "@example.com", "password-reset"))
        payload = {"email": self.email, "code": reset_code, "new_password": "Replacement-private-password"}
        path = "/auth/password-reset"
        self.assertEqual(self.client.post(path, json={**payload, "code": login_code}).status_code, 400)
        self.assertEqual(self.client.post(path, json={**payload, "new_password": "short"}).status_code, 422)
        self.assertEqual(self.client.post(path, json=payload).status_code, 200)
        self.assertEqual(self.client.post(path, json=payload).status_code, 400)
        self.assertEqual(self.client.get("/users/me", headers={
            "Authorization": "Bearer " + active["access_token"],
        }).status_code, 401)
        self.assertEqual(self.client.post("/auth/refresh", json={"refresh_token": active["refresh_token"]}).status_code, 401)
        self.assertEqual(self.client.post("/auth/login", json={"email": self.email, "password": PASSWORD}).status_code, 401)
        self.assertEqual(self.client.post("/auth/login", json={
            "email": self.email, "password": payload["new_password"],
        }).status_code, 200)

    def test_reset_code_does_not_follow_a_deleted_account_email(self):
        user = self.client.get("/users/me", headers=self.headers(self.email)).json()["data"]
        reset_code = self.code(self.email, "password-reset")
        self.assertEqual(self.client.post(f"/admin/directory/{user['id']}/delete",
                         headers=self.headers(self.admin, "admin"), json={}).status_code, 200)
        self.assertEqual(register_user(self.client, self.email, PASSWORD).status_code, 202)
        self.assertEqual(self.client.post("/auth/password-reset", json={
            "email": self.email, "code": reset_code, "new_password": "Replacement-private-password",
        }).status_code, 400)
        self.login(self.email)

    def test_delete_removes_activity_and_sessions_and_new_registration_is_empty(self):
        headers = self.headers(self.email)
        admin = self.headers(self.admin, "admin")
        identity = self.client.get("/users/me", headers=headers).json()["data"]
        user_id = identity["id"]
        added = self.client.post("/sync/workspace/templates", headers=headers,
            json={"expected_revision":0, "payload":[{"id":"old","name":"旧模板"}]})
        self.assertEqual(added.status_code, 200, added.text)
        logged = self.client.post("/sync/mutations", headers=headers, json={
            "mutationId":"created", "key":"sample", "expectedVersion":0,
            "event":{"date":"2026-01-10", "status":"done", "createdAt":"2026-01-09T05:00:00Z",
                "completedAt":"2026-01-10T10:00:00Z", "actualDurationSec":1200,
                "workout":{"id":"workout", "name":"上肢训练","startTime":"18:00","durationMin":25,
                    "items":[{"id":"push","action":"卧推","mode":"reps","sets":3,"reps":8,"targetSec":30,"restSec":15}]},
                "actuals":{"push":{"sets":3,"reps":8,"weightKg":25}}},
        })
        self.assertEqual(logged.status_code, 200, logged.text)
        old_path = f"/admin/directory/{user_id}/delete"
        self.assertEqual(self.client.post(old_path, headers=headers, json={}).status_code, 403)
        reply = self.client.post(old_path, headers=admin, json={})
        self.assertEqual(reply.status_code, 200, reply.text)
        self.assertEqual(self.client.get("/users/me", headers=headers).status_code, 401)
        self.assertEqual(self.client.post("/auth/login", json={"email":self.email,"password":PASSWORD}).status_code, 401)
        self.assertIsNone(self.code(self.email))
        self.assertEqual(register_user(self.client, self.email, PASSWORD).status_code, 202)
        replacement = self.headers(self.email)
        self.assertNotEqual(self.client.get("/users/me", headers=replacement).json()["data"]["id"], user_id)
        self.assertEqual(self.client.get("/sync/workspace", headers=replacement).json()["data"], {})
        self.assertEqual(self.client.get("/sync/changes", headers=replacement).json()["data"]["records"], [])

    def test_block_rejects_registration_and_keeps_admin_only_access(self):
        headers = self.headers(self.email)
        admin = self.headers(self.admin, "admin")
        identity = self.client.get("/users/me", headers=headers).json()["data"]
        path = f"/admin/directory/{identity['id']}/block"
        previously_issued = self.signup_code
        self.assertEqual(self.client.post(path, headers=admin, json={}).status_code, 200)
        self.assertIsNone(self.code(self.email.upper()))
        reply = self.client.post("/auth/register", json={"email": self.email.upper(),"password":PASSWORD,"code":previously_issued})
        self.assertEqual(reply.status_code, 403)
        self.assertEqual(reply.json()["error"]["code"], "email_blocked")
        self.assertEqual(self.client.post("/auth/register/code",json={"email":self.email}).status_code,403)
        self.assertEqual(self.client.post("/admin/settings/invite",headers=admin,json={"email":self.email}).status_code,403)

    def test_unblock_allows_only_new_empty_registration(self):
        headers = self.headers(self.email)
        admin = self.headers(self.admin, "admin")
        identity = self.client.get("/users/me", headers=headers).json()["data"]
        self.client.post("/sync/workspace/templates", headers=headers,
                         json={"expected_revision": 0, "payload": [{"id": "old", "name": "旧模板"}]}).raise_for_status()
        self.assertEqual(self.client.post(f"/admin/directory/{identity['id']}/block", headers=admin, json={}).status_code, 200)
        path = "/admin/blocked-emails"
        listed = self.client.get(path, headers=admin)
        self.assertEqual(listed.headers["Cache-Control"], "no-store")
        row = next(item for item in listed.json()["data"]["items"] if item["email"] == self.email)
        payload = {"email": self.email.upper(), "blocked_at": row["blocked_at"]}
        other = self.headers(self.new_ordinary())
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.get(path, headers=other).status_code, 403)
        self.assertEqual(self.client.post(path + "/unblock", headers=other, json=payload).status_code, 403)
        self.assertEqual(self.client.post(path + "/unblock", headers=admin, json={**payload, "blocked_at": "2025-01-01T12:00:00Z"}).status_code, 409)
        self.assertEqual(self.client.post(path + "/unblock", headers=admin, json=payload).status_code, 200)
        self.assertEqual(self.client.post(path + "/unblock", headers=admin, json=payload).status_code, 404)
        self.assertNotIn(self.email, [row["email"] for row in self.client.get(path, headers=admin).json()["data"]["items"]])
        self.assertEqual(self.client.post("/auth/login", json={"email": self.email, "password": PASSWORD}).status_code, 401)
        self.assertEqual(register_user(self.client, self.email, PASSWORD).status_code, 202)
        new_headers = self.headers(self.email)
        self.assertNotEqual(self.client.get("/users/me", headers=new_headers).json()["data"]["id"], identity["id"])
        self.assertEqual(self.client.get("/sync/workspace", headers=new_headers).json()["data"], {})
        self.assertEqual(self.client.get("/sync/changes", headers=new_headers).json()["data"]["records"], [])
        audit = self.client.get("/admin/settings/audit?event=admin_email_unblocked", headers=admin).json()["data"]["items"]
        self.assertTrue(any(row["event"].startswith("admin_email_unblocked:") for row in audit))

    def new_ordinary(self):
        address = uuid4().hex + "@example.com"
        self.assertEqual(register_user(self.client, address, PASSWORD).status_code, 202)
        return address

    def test_unblock_legacy_row_by_known_address(self):
        legacy = uuid4().hex + "@example.com"
        key = digest_token(legacy)
        admin = self.headers(self.admin, "admin")
        path = "/admin/blocked-emails"
        initial = self.client.get(path, headers=admin).json()["data"]["legacy_count"]
        with Session(self.app.state.engine) as db:
            db.add(EmailPolicy(email_digest=key, blocked_at=utc_now()))
            db.commit()
        listed = self.client.get(path, headers=admin).json()["data"]
        self.assertEqual(listed["legacy_count"], initial + 1)
        self.assertTrue(all(row["email"] != legacy for row in listed["items"]))
        self.assertEqual(self.client.post("/auth/register/code", json={"email": legacy}).status_code, 403)
        self.assertEqual(self.client.post(path + "/unblock", headers=admin, json={"email": legacy}).status_code, 200)
        self.assertEqual(self.client.get(path, headers=admin).json()["data"]["legacy_count"], initial)
        self.assertEqual(register_user(self.client, legacy, PASSWORD).status_code, 202)

    def test_browser_restore_uses_session_cookie_and_stops_after_server_restart(self):
        browser = self.enterContext(TestClient(create_app(Settings()), client=("127.0.0.1", 3133), root_path="/api"))
        response = browser.post("/api/admin/browser/login", json={"email":self.admin,"password":PASSWORD})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertNotIn("refresh_token", response.json()["data"])
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        restored = browser.post("/api/admin/browser/restore", json={})
        self.assertEqual(restored.status_code,200,restored.text)
        self.assertEqual(browser.post("/api/admin/browser/restore", json={},headers={"Origin":"https://invalid.example"}).status_code,403)
        browser.app.state.browser_epoch = uuid4().hex
        self.assertEqual(browser.post("/api/admin/browser/restore", json={}).status_code, 401)
