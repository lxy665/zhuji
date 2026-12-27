"""Regression coverage against the disposable MySQL schema for product upgrades."""

from base64 import b32decode
from datetime import timedelta
from hmac import digest
from os import environ
from time import time
from unittest import TestCase, skipUnless
from unittest.mock import patch
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import hash_password, utc_now
from app.main import create_app
from app.manage import manage
from app.models import AIProviderSecret, AppPresence
from registration_fixture import register_user


@skipUnless(environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires a disposable MySQL database")
class ProductTests(TestCase):
    def setUp(self):
        settings = Settings()
        self.assertEqual(settings.app_env, "test")
        self.assertTrue(settings.db_name.startswith("fitplan_test_"))
        source = "127.17.0." + str(uuid4().int % 240 + 1)
        self.app = create_app(settings)
        self.client = self.enterContext(TestClient(self.app, client=(source, 8000)))
        self.password = "A synthetic password for tests!"
        self.user_email = self.address("train")
        self.admin_email = self.address("coach")
        self.assertEqual(register_user(self.client, self.user_email, self.password).status_code, 202)
        manage("create-admin", self.admin_email, hash_password(self.password))
        self.user = self.login(self.user_email)
        self.admin = self.login(self.admin_email, True)

    def address(self, title):
        return f"{title}-{uuid4().hex}@example.com"

    def login(self, email, admin=False, otp=None):
        path = "/admin/auth/login" if admin else "/auth/login"
        data = {"email": email, "password": self.password}
        if otp is not None:
            data["otp"] = otp
        reply = self.client.post(path, json=data)
        self.assertEqual(reply.status_code, 200, reply.text)
        return {"Authorization": "Bearer " + reply.json()["data"]["access_token"]}

    def test_workspace_isolated_visible_across_sessions_and_rejects_stale_writes(self):
        self.assertEqual(self.client.get("/sync/workspace", headers=self.user).json()["data"], {})
        content = {"expected_revision": 0, "payload": [{"id": "t1", "name": "上肢练习"}]}
        saved = self.client.post("/sync/workspace/templates", headers=self.user, json=content)
        self.assertEqual(saved.status_code, 200, saved.text)
        second = self.login(self.user_email)
        self.assertEqual(self.client.get("/sync/workspace", headers=second).json()["data"]["templates"],
                         {"payload": content["payload"], "revision": 1})
        stale = self.client.post("/sync/workspace/templates", headers=second,
                                 json={"expected_revision": 0, "payload": []})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.json()["data"]["payload"], content["payload"])
        self.assertEqual(self.client.get("/sync/workspace", headers=self.admin).status_code, 403)
        self.assertEqual(self.client.post("/sync/workspace/settings", headers=second,
            json={"expected_revision": 0, "payload": {"ai": {"apiKey": "private"}}}).status_code, 422)
        legitimate = self.client.post("/sync/workspace/settings", headers=second,
            json={"expected_revision": 0, "payload": {"ai": {"enabled": True, "apiKey": "", "baseUrl": "", "model": ""}}})
        self.assertEqual(legitimate.status_code, 200, legitimate.text)

    def test_presence_is_foreground_only_and_expires(self):
        key = str(uuid4())
        def count():
            return self.client.get("/admin/online", headers=self.admin).json()["data"]["online"]
        initial = count()
        self.assertEqual(self.client.get("/admin/online", headers=self.user).status_code, 403)
        self.assertEqual(self.client.post("/app/presence", json={"connection_id":key,"foreground":True}).status_code, 200)
        self.assertEqual(count(), initial + 1)
        self.client.post("/app/presence", json={"connection_id":key,"foreground":False})
        self.assertEqual(count(), initial)
        self.client.post("/app/presence", json={"connection_id":key,"foreground":True})
        with Session(self.app.state.engine) as db, db.begin():
            db.get_one(AppPresence, UUID(key)).seen_at = utc_now() - timedelta(seconds=46)
        self.assertEqual(count(), initial)

    def test_presence_deduplicates_account_and_product_events_can_retry(self):
        first, second = str(uuid4()), str(uuid4())
        def appear(connection, headers):
            return self.client.post('/app/presence', headers=headers, json={'connection_id': connection, 'foreground': True})
        self.assertEqual(appear(first, self.user).status_code, 200)
        logged_elsewhere = self.login(self.user_email)
        self.assertEqual(appear(first, self.user).status_code, 401)
        with Session(self.app.state.engine) as db:
            self.assertIsNone(db.get(AppPresence, UUID(first)))
        for key in (str(uuid4()), second):
            self.assertEqual(appear(key, logged_elsewhere).status_code, 200)
        self.assertEqual(self.client.get('/admin/online', headers=self.admin).json()['data']['online'], 1)
        item = {'id': str(uuid4()), 'name': 'calendar_open', 'app_version': '2.6.0'}
        for _ in range(2):
            self.assertEqual(self.client.post('/app/events/batch', headers=logged_elsewhere, json=[item]).status_code, 200)
        account = self.client.get('/users/me', headers=logged_elsewhere).json()['data']['id']
        with Session(self.app.state.engine) as db, db.begin():
            from sqlalchemy import delete
            db.execute(delete(AppPresence).where(AppPresence.owner_user_id == UUID(account)))
        summary = self.client.get('/admin/directory/' + account, headers=self.admin).json()['data']
        self.assertEqual(summary['events']['calendar_open'], 1)

    def test_invite_activates_once_and_user_insights_exclude_administrators(self):
        info = {"email": self.address("assistant")}
        self.assertEqual(self.client.post("/admin/settings/invite", headers=self.user, json=info).status_code, 403)
        invite = self.client.post("/admin/settings/invite", headers=self.admin, json=info)
        self.assertEqual(invite.status_code, 200, invite.text)
        body = {"token":invite.json()["data"]["token"],"password":self.password}
        self.assertEqual(self.client.post("/admin/activate", json=body).status_code, 200)
        self.assertEqual(self.client.post("/admin/activate", json=body).status_code, 400)
        self.login(info["email"], True)
        self.assertEqual(self.client.get("/admin/directory", params={"q":info["email"]},headers=self.admin).json()["data"]["total"],0)
        insights = self.client.get("/admin/insights", headers=self.admin)
        self.assertEqual(insights.status_code, 200, insights.text)

    def test_admin_password_recovery_requires_admin_single_use_and_preserves_mfa(self):
        sender = "/admin/settings/password-recovery"
        receiver = "/admin/password-recovery"
        email = self.address("recovery-admin")
        manage("create-admin", email, hash_password(self.password))
        target = self.login(email, True)
        info = {"email": email}
        self.assertEqual(self.client.post(sender, headers=self.user, json=info).status_code, 403)
        self.assertEqual(self.client.post(sender, headers=self.admin, json={"email": self.admin_email}).status_code, 409)
        self.assertEqual(self.client.post(sender, headers=self.admin, json={"email": self.user_email}).status_code, 404)
        old_link = self.client.post(sender, headers=self.admin, json=info).json()["data"]["token"]
        new_link = self.client.post(sender, headers=self.admin, json=info).json()["data"]["token"]
        password = "Abcdef1g"
        body = {"token": new_link, "password": password}
        weak = self.client.post(receiver, json={**body, "password": "abcdef12"})
        self.assertEqual(weak.status_code, 422)
        self.assertIn("三类", weak.json()["error"]["message"])
        self.assertEqual(self.client.post(receiver, json={**body, "token": old_link}).status_code, 400)
        with patch("app.api.operator.utc_now", return_value=utc_now() + timedelta(minutes=31)):
            self.assertEqual(self.client.post(receiver, json=body).status_code, 400)
        self.assertEqual(self.client.get("/admin/settings/team", headers=target).status_code, 200)

        seed = self.client.post("/admin/settings/mfa/start", headers=target, json={"password": self.password})
        secret = b32decode(seed.json()["data"]["secret"])
        step = int(time()) // 30
        def otp(counter):
            raw = digest(secret, counter.to_bytes(8, "big"), "sha1")
            offset = raw[-1] & 15
            return f"{(int.from_bytes(raw[offset:offset+4], 'big') & 0x7fffffff) % 1000000:06d}"

        self.assertEqual(self.client.post("/admin/settings/mfa/enable", headers=target,
            json={"password": self.password, "otp": otp(step - 1)}).status_code, 200)
        self.assertEqual(self.client.post(receiver, json=body).json()["error"]["code"], "mfa_required")
        reset = self.client.post(receiver, json={**body, "otp": otp(step)})
        self.assertEqual(reset.status_code, 200, reset.text)
        self.assertEqual(self.client.post(receiver, json=body).status_code, 400)
        self.assertEqual(self.client.get("/admin/settings/team", headers=target).status_code, 401)
        login = "/admin/auth/login"
        self.assertEqual(self.client.post(login, json={"email": email, "password": self.password}).status_code, 401)
        self.assertEqual(self.client.post(login, json={"email": email, "password": password}).json()["error"]["code"],
                         "mfa_required")
        self.assertEqual(self.client.post(login, json={"email": email, "password": password, "otp": otp(step + 1)}).status_code, 200)

    def test_admin_managed_deepseek_key_is_encrypted_and_used_for_the_next_app_request(self):
        path = "/admin/settings/deepseek"
        candidate = "sk-" + "fixture" * 5
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.post(path, headers=self.user, json={"api_key": candidate}).status_code, 403)
        with patch.object(self.app.state.settings, "ai_api_key", type(self.app.state.settings.ai_api_key)("fixture-environment-key")):
            old = self.client.get(path, headers=self.admin).json()["data"]
            self.assertEqual(old["source"], "environment")
            with patch("app.api.product.build_opener") as factory:
                upstream = factory.return_value.open.return_value.__enter__.return_value
                upstream.read.return_value = b'{"choices":[{"message":{"content":"ok"}}]}'
                body = {"app_version": "3.3.4", "messages": [{"role": "user", "content": "fixture"}]}
                result = self.client.post("/app/ai", headers=self.user, json=body)
                self.assertEqual(result.status_code, 200, result.text)
                self.assertEqual(factory.return_value.open.call_args.args[0].get_header("Authorization"),
                                 "Bearer fixture-environment-key")
                try:
                    saved = self.client.post(path, headers=self.admin, json={"api_key": candidate})
                    self.assertEqual(saved.status_code, 200, saved.text)
                    self.assertNotIn(candidate, saved.text)
                    status = self.client.get(path, headers=self.admin)
                    self.assertEqual(status.headers["Cache-Control"], "no-store")
                    self.assertEqual(status.json()["data"]["source"], "web")
                    self.assertNotIn(candidate, status.text)
                    with Session(self.app.state.engine) as db:
                        self.assertNotIn(candidate, db.get_one(AIProviderSecret, "deepseek").ciphertext)
                    result = self.client.post("/app/ai", headers=self.user, json=body)
                    self.assertEqual(result.status_code, 200, result.text)
                    self.assertEqual(factory.return_value.open.call_args.args[0].get_header("Authorization"),
                                     f"Bearer {candidate}")
                finally:
                    with Session(self.app.state.engine) as db, db.begin():
                        row = db.get(AIProviderSecret, "deepseek")
                        if row:
                            db.delete(row)

    def test_totp_is_required_and_not_reusable_at_login(self):
        result = self.client.post("/admin/settings/mfa/start", headers=self.admin,json={"password":self.password})
        self.assertEqual(result.status_code, 200, result.text)
        secret = b32decode(result.json()["data"]["secret"])
        def otp(step):
            raw = digest(secret, step.to_bytes(8,"big"),"sha1")
            offset=raw[-1]&15
            return f"{(int.from_bytes(raw[offset:offset+4],'big') & 0x7fffffff)%1000000:06d}"
        step = int(time())//30
        enabled = self.client.post("/admin/settings/mfa/enable",headers=self.admin,
                                   json={"password":self.password,"otp":otp(step-1)})
        self.assertEqual(enabled.status_code,200,enabled.text)
        payload={"email":self.admin_email,"password":self.password}
        denied=self.client.post("/admin/auth/login",json=payload)
        self.assertEqual(denied.json()["error"]["code"],"mfa_required")
        self.login(self.admin_email,True,otp(step))
        replay=self.client.post("/admin/auth/login",json={**payload,"otp":otp(step)})
        self.assertEqual(replay.json()["error"]["code"],"mfa_invalid")
