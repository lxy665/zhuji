"""Android releases. Store immutable APKs and metadata together on a persistent volume."""
from contextlib import contextmanager
from threading import Lock
import base64
import hashlib
import json
import os
import re
import time
import struct
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.api.accounts import Admin

router = APIRouter(tags=["Android releases"])
ROOT = Path(os.environ.get("FITPLAN_APK_DIR", str(Path.home() / ".fitplan-apks")))
LIMIT = 256 * 1024 * 1024
VERSION = r"^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$"


def key(value: str):
    return tuple(map(int, value.split(".")))


def listing():
    rows = []
    for path in ROOT.glob("*.json"):
        try:
            rows.append(json.loads(path.read_text("utf8")))
        except FileNotFoundError:
            continue
    return sorted(rows, key=lambda row: key(row["version"]), reverse=True)


def published_versions():
    return [r["version"] for r in listing()]


_mutex = Lock()


@contextmanager
def release_lock():
    # Serialize version selection and atomic metadata replacement across Linux workers.
    ROOT.mkdir(parents=True, exist_ok=True)
    with _mutex, (ROOT / ".publish.lock").open("a+b") as lock:
        if os.name == "posix":
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def save(row):
    temp = ROOT / (str(uuid4()) + ".tmp")
    try:
        temp.write_text(json.dumps(row, ensure_ascii=False), encoding="utf8")
        temp.replace(ROOT / (row["version"] + ".json"))
    finally:
        temp.unlink(missing_ok=True)


def public(row):
    if not row:
        return None
    return {k: v for k, v in row.items() if k != "history"}


def active(rows):
    return next((r for r in rows if not r.get("withdrawn")), None)


class Chunk(BaseModel):
    upload: UUID
    offset: int = Field(ge=0, lt=LIMIT)
    content: str = Field(min_length=4, max_length=800000)


class Publish(BaseModel):
    version: str = Field(pattern=VERSION)
    notes: str = Field(min_length=1, max_length=1200)
    upload: UUID | None = None
    restore: str | None = Field(default=None, max_length=64)
    size: int = Field(gt=0, le=LIMIT)
    reuse: str | None = Field(default=None, pattern=VERSION)


def staging(admin, upload):
    return ROOT / f"{admin.user.id}-{upload}.part"


@router.post("/admin/releases/chunk")
def append_chunk(body: Chunk, admin: Admin):
    ROOT.mkdir(parents=True, exist_ok=True)
    if not body.offset:
        for old in ROOT.glob("*.part"):
            if old.stat().st_mtime < time.time() - 86400:
                old.unlink(missing_ok=True)
    try:
        data = base64.b64decode(body.content, validate=True)
    except ValueError:
        raise HTTPException(422, "安装包分片无效")
    if body.offset + len(data) > LIMIT:
        raise HTTPException(413, "安装包最大为 256 MB")
    path = staging(admin, body.upload)
    with path.open("ab") as f:
        if f.tell() != body.offset:
            raise HTTPException(409, "上传进度已变化，请重新上传")
        f.write(data)
    return {"data": {"received": body.offset + len(data)}}


def validate_apk(path: Path):
    try:
        with zipfile.ZipFile(path) as apk:
            xml = apk.getinfo("AndroidManifest.xml")
            if xml.file_size > 2_000_000 or "classes.dex" not in apk.namelist():
                raise ValueError
            manifest = apk.read(xml)
            package = "com.fitplan.app"
            if not any((package + "\0").encode(codec) in manifest for codec in ("utf8", "utf-16-le")):
                raise ValueError
    except (zipfile.BadZipFile, KeyError, ValueError, RuntimeError):
        raise HTTPException(422, "请选择铸己 Android 正式安装包")


@router.post("/admin/releases/publish")
def publish(body: Publish, admin: Admin):
    with release_lock():
        return publish_locked(body, admin)


def publish_locked(body, admin):
    rows = listing()
    previous = next((r for r in rows if r["version"] == body.version), None)
    if (previous and not previous.get("withdrawn")) or body.restore != (previous or {}).get("withdrawn"):
        raise HTTPException(409, "版本状态已变化，请刷新发布历史")
    top = active(rows)
    if not body.notes.strip() or bool(body.upload) == bool(body.reuse):
        raise HTTPException(422, "请填写更新说明并选择一个安装包")
    if top and key(body.version) <= key(top["version"]):
        raise HTTPException(409, "版本号必须高于已发布版本")
    if body.reuse:
        source = next((r for r in rows if r["version"] == body.reuse), None)
        if not source or source["size"] != body.size:
            raise HTTPException(404, "找不到原安装包")
        if source.get("withdrawn") and source != previous:
            raise HTTPException(409, "请选择可用的安装包")
        digest = source["sha256"]
        if not (ROOT / (digest + ".apk")).is_file():
            raise HTTPException(404, "原安装包已丢失，请重新上传")
    else:
        path = staging(admin, body.upload)
        if not path.exists() or path.stat().st_size != body.size:
            raise HTTPException(422, "上传尚未完成")
        validate_apk(path)
        if apk_version(path) != body.version:
            raise HTTPException(422, "版本号与安装包不一致。请填写包内版本号，验证更新流程可选择复用安装包。")
        with path.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        path.replace(ROOT / (digest + ".apk"))
    row = dict(version=body.version, notes=body.notes.strip(), size=body.size, sha256=digest,
               published=datetime.now(timezone.utc).isoformat(), reuse=body.reuse)
    if previous:
        row["history"] = [*previous.get("history", []), public(previous)]
        row["revision"] = uuid4().hex
        if body.reuse == body.version:
            row["reuse"] = previous.get("reuse")
            if not row["reuse"] and apk_version(ROOT / (digest + ".apk")) != body.version:
                raise HTTPException(422, "原安装包版本不匹配，请重新上传")
    save(row)
    return {"data": row}


def apk_version(path: Path):
    """Read the literal versionName from Android's binary XML, without executing the archive."""
    try:
        with zipfile.ZipFile(path) as apk:
            if apk.getinfo("AndroidManifest.xml").file_size > 2_000_000:
                return None
            xml = apk.read("AndroidManifest.xml")
        def uint(offset):
            return struct.unpack_from("<I", xml, offset)[0]

        pos = 8
        while pos + 8 <= len(xml):
            kind, header, length = struct.unpack_from("<HHI", xml, pos)
            if length < 8 or pos + length > len(xml):
                return None
            if kind == 1:
                pool = pos + header
                count = uint(pos + 8)
                utf8 = uint(pos + 16) & 256
                start = pos + uint(pos + 20)
            elif kind == 0x102:
                def string(index):
                    if index >= count:
                        return ""
                    off = start + uint(pool + 4 * index)
                    if utf8:
                        off += 2 if xml[off] & 128 else 1
                        off += 2 if xml[off] & 128 else 1
                        return xml[off:off+80].split(b"\0")[0].decode()
                    off += 4 if xml[off+1] & 128 else 2
                    return xml[off:off+160].decode("utf-16-le", errors="replace").split("\0")[0]

                ext = pos + header
                first, size, n = struct.unpack_from("<HHH", xml, ext+8)
                if string(uint(ext+4)) != "manifest" or size < 20 or n > 256:
                    return None
                for i in range(n):
                    attr = ext + first + size*i
                    if string(uint(attr+4)) == "versionName" and xml[attr+15] == 3:
                        value = string(uint(attr+16))
                        return value if re.fullmatch(VERSION, value) else None
                return None
            pos += length
    except (OSError, KeyError, IndexError, ValueError, struct.error, zipfile.BadZipFile, UnboundLocalError):
        return None


def admin_listing():
    rows = listing()
    top = active(rows)
    if top and not top.get("reuse"):
        original = apk_version(ROOT / (top["sha256"] + ".apk"))
        if original and key(original) < key(top["version"]):
            top["reuse"] = original
        elif not original:
            top["reuse"] = next((row["version"] for row in reversed(rows) if row != top
                                 and row["sha256"] == top["sha256"]), None)
    return rows


class Withdrawal(BaseModel):
    published: str | None = Field(default=None, max_length=64)
    version: str = Field(pattern=VERSION)


@router.post("/admin/releases/withdraw")
def withdraw(body: Withdrawal, admin: Admin):
    with release_lock():
        top = active(admin_listing())
        if not top or top["version"] != body.version or (body.published and body.published != top["published"]):
            raise HTTPException(409, "只能撤回当前推送的版本，请刷新发布历史")
        top["withdrawn"] = datetime.now(timezone.utc).isoformat()
        save(top)
    return {"data": {"withdrawn": body.version}}


@router.get("/admin/releases")
def history(admin: Admin):
    return {"data": {"items": admin_listing()}}


def website_release():
    for row in listing():
        if row.get("withdrawn") or row.get("reuse"):
            continue
        path = ROOT / (row["sha256"] + ".apk")
        if not path.is_file() or path.stat().st_size != row["size"]:
            continue
        if apk_version(path) == row["version"]:
            return row
    return None


@router.get("/app/releases/website")
def website(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return {"data": {"latest": public(website_release())}}


@router.get("/app/releases/latest")
def latest(response: Response, current: str = "0.0.0"):
    response.headers["Cache-Control"] = "no-store"
    if not re.fullmatch(VERSION, current):
        raise HTTPException(422, "版本号格式不正确")
    rows = listing()
    top = active(rows)
    installed = next((row for row in rows if row["version"] == current), None)
    return {"data": {"latest": public(top) if top and key(top["version"]) > key(current) else None,
                     "current": public(installed)}}


@router.get("/app/releases/{digest}.apk")
def download(digest: str):
    if not any(row["sha256"] == digest and not row.get("withdrawn") for row in listing()):
        raise HTTPException(404, "安装包不存在")
    path = ROOT / (digest + ".apk")
    if not path.is_file():
        raise HTTPException(404, "安装包不可用")
    return FileResponse(path, media_type="application/vnd.android.package-archive", filename="zhuji.apk",
                        headers={"Cache-Control": "no-store"})
