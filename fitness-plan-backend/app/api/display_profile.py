"""Account-owned profile data shared only with challenge members."""
import base64
import binascii
from typing import Annotated
from fastapi import APIRouter, HTTPException
from pydantic import StringConstraints
from app.api.accounts import Current, Db
from app.api.auth_schemas import Input
from app.core.responses import SuccessResponse
from app.services.accounts import lock_principal

router = APIRouter(prefix="/users/me/display-profile", tags=["Users"])

class Profile(Input):
    nickname: Annotated[str, StringConstraints(strip_whitespace=True, max_length=24)] = ""
    avatar: Annotated[str, StringConstraints(max_length=80_000)] | None = None

def shown(user):
    return {"nickname": user.nickname, "avatar": user.avatar_data}

def image_value(value):
    if not value:
        return None
    header, _, encoded = value.partition(",")
    if header not in ("data:image/jpeg;base64", "data:image/png;base64"):
        raise HTTPException(422, "请选择 JPG 或 PNG 图片")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(422, "头像图片无法读取") from None
    valid = (data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9")) if "jpeg" in header else (
        data.startswith(b"\x89PNG\r\n\x1a\n") and data.endswith(b"IEND\xaeB\x60\x82"))
    if not valid:
        raise HTTPException(422, "头像图片无法读取")
    return value

@router.get("")
def get_profile(principal: Current):
    return SuccessResponse(data=shown(principal.user))

@router.post("")
def save_profile(payload: Profile, db: Db, principal: Current):
    user = lock_principal(db, principal)
    if any(not character.isprintable() for character in payload.nickname):
        raise HTTPException(422, "昵称不能包含换行或控制字符")
    user.nickname = payload.nickname or None
    user.avatar_data = image_value(payload.avatar)
    db.commit()
    return SuccessResponse(data=shown(user))
