"""Integration tests against a disposable, migrated MySQL test schema."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from hashlib import sha256
from os import environ
from secrets import token_urlsafe
from time import sleep
from unittest import TestCase, skipUnless
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from registration_fixture import register_user, request_code

from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import hash_password, utc_now
from app.main import create_app
from app.manage import manage
from app.models import AuthAudit, AuthSession, AuthThrottle, RegistrationCode, User
from app.services.registration import keyed_digest

PASSWORD = "Example-test-password"
NEW_PASSWORD = "Different-test-password"


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class AccountTests(TestCase):
    def setUp(self):
        self.settings = Settings()
        self.assertEqual(self.settings.app_env, "test")
        self.assertTrue(self.settings.db_name.startswith("fitplan_test_"))
        self.engine = build_engine(self.settings)
        self.addCleanup(self.engine.dispose)
        self.source = f"127.{uuid4().int % 16 + 1}.{uuid4().int % 256}.{uuid4().int % 254 + 1}"
        self.client = self.new_client(self.settings)

    def new_client(self, settings):
        return self.enterContext(TestClient(create_app(settings), client=(self.source, 12000)))

    def expect(self, response, status):
        self.assertEqual(response.status_code, status, response.text if response.status_code >= 400 else "")
        self.assertIn("X-Request-ID", response.headers)
        if status >= 400:
            body = response.json()["error"]
            self.assertEqual(body["request_id"], response.headers["X-Request-ID"])
            return body
        return response.json()["data"]

    def register(self, client=None):
        client = client or self.client
        email = f"case-{uuid4().hex}@example.com"
        self.expect(register_user(client, email, PASSWORD), 202)
        return email

    def login(self, email, password=PASSWORD, client=None):
        client = client or self.client
        response = client.post("/auth/login", json={"email": email, "password": password})
        data = self.expect(response, 200)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        return data

    @staticmethod
    def headers(tokens):
        return {"Authorization": "Bearer " + tokens["access_token"]}

    def test_bad_login_hashes_duplicate_registration_and_audit(self):
        email = self.register()
        with Session(self.engine) as db, db.begin():
            entry = db.get_one(RegistrationCode, keyed_digest(self.settings, "address", email))
            entry.sent_at -= timedelta(minutes=2)
        duplicate = register_user(self.client, email.upper(), NEW_PASSWORD)
        self.assertEqual(self.expect(duplicate, 202), {"status": "registration_received"})
        response = self.client.post("/auth/login", json={"email": email, "password": "wrong"})
        reply = self.expect(response, 401)
        missing = self.expect(self.client.post(
            "/auth/login", json={"email": "missing@example.com", "password": "wrong"}
        ), 401)
        self.assertEqual(reply["message"], "邮箱或密码错误")
        self.assertEqual(reply["message"], missing["message"])
        self.assertEqual(response.headers["WWW-Authenticate"], "Bearer")
        self.assertNotIn(email, response.text)
        self.assertNotIn("wrong", response.text)
        tokens = self.login(email.upper())
        with Session(self.engine) as db:
            user = db.scalar(select(User).where(User.email == email))
            self.assertTrue(user.password_hash.startswith("$argon2id$"))
            self.assertNotIn(PASSWORD, user.password_hash)
            stored = db.scalar(select(AuthSession).where(AuthSession.owner_user_id == user.id))
            self.assertEqual(stored.refresh_digest, sha256(tokens["refresh_token"].encode()).digest())
            self.assertEqual(db.scalar(select(AuthAudit.event).where(
                AuthAudit.request_id == response.headers["X-Request-ID"]
            )), "login_denied")

    def test_personal_profile_scope_and_admin(self):
        self.expect(self.client.get("/users/me/profile"), 401)
        email_a, email_b = self.register(), self.register()
        a, b = (self.headers(self.login(email)) for email in (email_a, email_b))
        info_a = self.expect(self.client.get("/users/me", headers=a), 200)
        info_b = self.expect(self.client.get("/users/me", headers=b), 200)
        self.assertEqual((info_a["role"], info_b["role"]), ("user", "user"))
        self.expect(self.client.patch("/users/me/profile", headers=b, json={"age": 35}), 200)
        self.expect(self.client.patch("/users/me/profile", headers=a, json={"age": 23}), 200)
        own = self.expect(self.client.get(
            "/users/me/profile", headers=a, params={"owner_user_id": info_b["id"]}
        ), 200)
        self.assertEqual(own["age"], 23)
        self.expect(self.client.patch("/users/me/profile", headers=a, json={
            "owner_user_id": info_b["id"], "age": 50,
        }), 422)
        self.assertEqual(self.expect(self.client.get("/users/me/profile", headers=b), 200)["age"], 35)
        self.expect(self.client.get("/admin/users", headers=a), 403)
        admin_email = f"admin-{uuid4().hex}@example.com"
        manage("create-admin", admin_email, hash_password(PASSWORD))
        self.expect(self.client.get("/admin/users", headers=b), 403)
        admin_tokens = self.expect(self.client.post(
            "/admin/auth/login", json={"email": admin_email, "password": PASSWORD},
        ), 200)
        admin = self.headers(admin_tokens)
        admin_id = self.expect(self.client.get("/admin/auth/me", headers=admin), 200)["id"]
        response = self.client.get("/admin/users", headers=admin, params={"limit": 100})
        records = self.expect(response, 200)
        self.assertTrue({info_a["id"], info_b["id"]} <= {item["id"] for item in records})
        self.assertTrue(all("***@" in item["email"] for item in records))
        self.assertNotIn(email_a, response.text)
        self.assertNotIn("password_hash", response.text)
        self.assertNotIn("refresh_digest", response.text)
        with Session(self.engine) as db:
            event = db.scalar(select(AuthAudit).where(AuthAudit.request_id == response.headers["X-Request-ID"]))
            self.assertEqual(event.event, "admin_users_listed")
            self.assertEqual(event.user_id, UUID(admin_id))

    def test_refresh_rotation_race_and_logout(self):
        tokens = self.login(self.register())
        old = {"refresh_token": tokens["refresh_token"]}

        def refresh():
            return self.client.post("/auth/refresh", json=old)

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = [job.result() for job in (pool.submit(refresh), pool.submit(refresh))]
        self.assertEqual(sorted(response.status_code for response in responses), [200, 401])
        new = self.expect(next(r for r in responses if r.status_code == 200), 200)
        self.assertNotEqual(new["refresh_token"], tokens["refresh_token"])
        self.expect(self.client.post("/auth/refresh", json=old), 401)
        self.expect(self.client.post("/auth/logout", json={"refresh_token": new["refresh_token"]}), 200)
        self.expect(self.client.get("/users/me", headers=self.headers(tokens)), 401)
        self.expect(self.client.get("/users/me", headers=self.headers(new)), 401)
        self.expect(self.client.post("/auth/refresh", json={"refresh_token": new["refresh_token"]}), 401)

    def test_password_change_and_account_state_revoke_sessions(self):
        email = self.register()
        first, second = self.login(email), self.login(email)
        route = "/auth/change-password"
        payload = {"current_password": "wrong", "new_password": NEW_PASSWORD}
        self.expect(self.client.post(route, headers=self.headers(second), json=payload), 401)
        payload["current_password"] = PASSWORD
        self.expect(self.client.post(route, headers=self.headers(second), json=payload), 200)
        self.expect(self.client.get("/users/me", headers=self.headers(first)), 401)
        self.expect(self.client.post("/auth/refresh", json={"refresh_token": second["refresh_token"]}), 401)
        self.expect(self.client.post("/auth/login", json={"email": email, "password": PASSWORD}), 401)
        tokens = self.login(email, NEW_PASSWORD)
        manage("disable", email)
        self.expect(self.client.get("/users/me", headers=self.headers(tokens)), 401)
        self.expect(self.client.post("/auth/login", json={"email": email, "password": NEW_PASSWORD}), 401)
        manage("enable", email)
        self.expect(self.client.get("/users/me", headers=self.headers(tokens)), 401)
        self.assertEqual(self.expect(self.client.get(
            "/users/me", headers=self.headers(self.login(email, NEW_PASSWORD)),
        ), 200)["status"], "active")

    def test_app_login_replaces_password_and_email_code_sessions(self):
        email = self.register()
        other = self.new_client(self.settings)
        with ThreadPoolExecutor(max_workers=2) as pool:
            devices = [pool.submit(self.login, email, client=client) for client in (self.client, other)]
            previous = [job.result() for job in devices]
        replies = [self.client.get("/users/me", headers=self.headers(tokens)) for tokens in previous]
        self.assertEqual(sorted(reply.status_code for reply in replies), [200, 401])
        self.assertEqual(next(reply for reply in replies if reply.status_code == 401).json()["error"]["code"],
                         "session_replaced")
        code = request_code(other, email, "login")
        newest = self.expect(other.post("/auth/login/verify", json={"email": email, "code": code}), 200)
        for tokens in previous:
            self.assertEqual(self.expect(other.post("/auth/refresh",
                json={"refresh_token": tokens["refresh_token"]}), 401)["code"], "session_replaced")
        self.expect(other.get("/users/me", headers=self.headers(newest)), 200)
        self.login(email)
        self.assertEqual(self.expect(other.get("/users/me", headers=self.headers(newest)), 401)["code"], "session_replaced")

    def test_expired_access_and_refresh(self):
        client = self.new_client(self.settings.model_copy(update={"auth_access_seconds": 1}))
        email = self.register(client)
        tokens = self.login(email, client=client)
        sleep(1.2)
        self.expect(client.get("/users/me", headers=self.headers(tokens)), 401)
        updated = self.expect(client.post("/auth/refresh", json={"refresh_token": tokens["refresh_token"]}), 200)
        with Session(self.engine) as db, db.begin():
            owner = db.scalar(select(User.id).where(User.email == email))
            db.execute(update(AuthSession).where(AuthSession.owner_user_id == owner).values(
                expires_at=utc_now() - timedelta(seconds=10)
            ))
        self.expect(client.post("/auth/refresh", json={"refresh_token": updated["refresh_token"]}), 401)

    def test_login_limit_and_recovery(self):
        client = self.new_client(self.settings.model_copy(update={"auth_attempt_limit": 2}))
        email = self.register(client)
        bad = {"email": email, "password": "wrong"}
        for _ in range(2):
            self.expect(client.post("/auth/login", json=bad), 401)
        limited = client.post("/auth/login", json=bad)
        self.expect(limited, 429)
        self.assertIn(int(limited.headers["Retry-After"]), range(1, 61))
        with Session(self.engine) as db, db.begin():
            row = db.get_one(AuthThrottle, sha256(f"login:{self.source}".encode()).digest())
            row.window_started_at = utc_now() - timedelta(seconds=61)
        self.login(email, client=client)

    def test_registration_code_is_required_bound_and_single_use(self):
        email = f"verification-{uuid4().hex}@example.com"
        credentials = {"email": email, "password": PASSWORD}
        self.expect(self.client.post("/auth/register", json=credentials), 422)
        code = request_code(self.client, email)
        self.expect(self.client.post("/auth/login", json=credentials), 401)
        self.expect(self.client.post("/auth/register", json={
            **credentials, "email": f"other-{email}", "code": code,
        }), 400)
        self.expect(self.client.post("/auth/register", json={**credentials, "code": code}), 202)
        self.expect(self.client.post("/auth/register", json={**credentials, "code": code}), 400)
        self.login(email)

    def test_validation_and_health_remain_independent(self):
        self.expect(self.client.get("/health"), 200)
        self.expect(self.client.get("/ready"), 200)
        self.expect(self.client.post("/auth/register", json={
            "email": "invalid", "password": token_urlsafe(), "role": "admin",
        }), 422)
        email = self.register()
        client = self.new_client(self.settings.model_copy(update={"auth_jwt_secret": type(self.settings.auth_jwt_secret)("")}))
        result = self.expect(client.post("/auth/login", json={"email": email, "password": PASSWORD}), 503)
        self.assertEqual(result["code"], "authentication_unavailable")
        self.expect(client.get("/health"), 200)
