"""Exercise a restored copy in its network-isolated Docker namespace."""
import json
from secrets import token_urlsafe
from subprocess import Popen
from sys import executable
from time import sleep
from urllib.error import URLError
from urllib.request import Request, urlopen
from uuid import uuid4

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import hash_password
from app.models import User

ORIGIN = "http://127.0.0.1:18099"


def request(path, body=None, token=None):
    headers = {"Content-Type": "application/json"} if body else {}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = Request(ORIGIN + path, json.dumps(body).encode() if body else None, headers)
    with urlopen(req, timeout=10) as reply:
        return json.load(reply)["data"]


def main():
    settings = Settings()
    if settings.db_name != "fitplan_restore" or settings.db_host != "127.0.0.1" or settings.app_env != "test":
        raise RuntimeError("只能在隔离恢复库运行")
    password = token_urlsafe(30)
    email = "restore-" + uuid4().hex + "@example.org"
    engine = build_engine(settings)
    try:
        with Session(engine) as db, db.begin():
            db.add(User(email=email, password_hash=hash_password(password), role="admin"))
    finally:
        engine.dispose()
    with Popen([executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
                "--port", "18099", "--no-access-log"]) as server:
        try:
            for _ in range(80):
                if server.poll() is not None:
                    raise RuntimeError("恢复环境 API 启动失败")
                try:
                    if request("/ready")["database"] == "ok":
                        break
                except URLError:
                    sleep(.25)
            else:
                raise RuntimeError("恢复环境数据库未就绪")
            access = request("/admin/auth/login", {"email": email, "password": password})["access_token"]
            for path in ("/admin/directory", "/admin/challenges", "/admin/operations"):
                if "items" not in request(path, token=access):
                    raise RuntimeError(f"恢复环境接口异常: {path}")
            print("恢复验证通过：管理员登录、用户目录、挑战列表和运行明细")
        finally:
            if server.poll() is None:
                server.terminate()


if __name__ == "__main__":
    main()
