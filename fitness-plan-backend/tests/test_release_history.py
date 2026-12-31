import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi import HTTPException, Response

from app.api import releases as api


class ReleaseHistoryTest(unittest.TestCase):
    def test_withdraw_and_restore(self):
        with TemporaryDirectory() as folder, patch.object(api, "ROOT", Path(folder)), patch.object(
            api, "apk_version", return_value="1.0.0"
        ):
            tmp_path = Path(folder)
            digest = "a" * 64
            (tmp_path / (digest + ".apk")).write_bytes(b"apk")
            api.save(dict(version="1.0.0", size=3, sha256=digest, notes="首版", published="initial"))
            api.publish(api.Publish(version="1.0.1", size=3, reuse="1.0.0", notes="验证"), None)
            assert api.website_release()["version"] == "1.0.0"
            with self.assertRaises(HTTPException) as exc:
                api.withdraw(api.Withdrawal(version="1.0.0"), None)
            assert exc.exception.status_code == 409
            api.withdraw(api.Withdrawal(version="1.0.1"), None)
            assert api.latest(Response(), "1.0.1")["data"]["latest"] is None
            api.withdraw(api.Withdrawal(version="1.0.0"), None)
            assert api.website_release() is None
            with self.assertRaises(HTTPException) as exc:
                api.download(digest)
            assert exc.exception.status_code == 404
            previous = api.listing()[1]
            restore = api.Publish(version="1.0.0", size=3, reuse="1.0.0", notes="恢复", restore=previous["withdrawn"])
            api.publish(restore, None)
            assert api.listing()[1]["history"] == [previous]
            assert api.website_release()["version"] == "1.0.0"
            installed = api.latest(Response(), "1.0.0")["data"]["current"]
            assert installed["notes"] == "恢复" and "history" not in installed
            with self.assertRaises(HTTPException) as exc:
                api.publish(restore, None)
            assert exc.exception.status_code == 409
