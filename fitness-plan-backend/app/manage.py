"""Local operator commands for account administration."""

import argparse
from getpass import getpass
from uuid import uuid4

from email_validator import EmailNotValidError, validate_email
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import build_engine
from app.core.security import hash_password, password_policy_error, utc_now
from app.models import AdminFactor, User
from app.services.accounts import account_by_email, audit, lock_user, revoke_sessions
from app.services.email_policy import lock_email


def manage(command: str, email: str, password_hash: str | None = None) -> None:
    email = validate_email(email, check_deliverability=False).normalized
    engine = build_engine(Settings())
    try:
        with Session(engine) as db, db.begin():
            if command == "create-admin" and lock_email(db, email).blocked_at is not None:
                raise ValueError("该邮箱已被停用")
            account = account_by_email(db, email)
            if command == "create-admin":
                if account is not None:
                    raise ValueError("该邮箱已被使用，请选择另一个管理员邮箱")
                if not password_hash:
                    raise ValueError("缺少密码校验数据")
                user = User(email=email.casefold(), password_hash=password_hash, role="admin")
                db.add(user)
                db.flush()
                audit(db, "operator_admin_created", uuid4().hex, user.id)
                return
            if account is None:
                raise ValueError("账号不存在")
            user = lock_user(db, account.id)
            if user is None or user.archived_at is not None:
                raise ValueError("账号不存在或已归档")
            if command == "disable":
                user.disabled_at = utc_now()
            elif command == "enable":
                user.disabled_at = None
            elif command == "reset-mfa":
                factor = db.get(AdminFactor, user.id)
                if factor is not None:
                    db.delete(factor)
            elif command == "set-password":
                if password_hash is None:
                    raise ValueError("缺少密码校验数据")
                user.password_hash = password_hash
            else:
                raise ValueError("无法识别的账号操作")
            revoke_sessions(db, user.id)
            audit(db, f"operator_{command}", uuid4().hex, user.id)
    except IntegrityError as exc:
        if command == "create-admin" and exc.orig.args[0] == 1062:
            raise ValueError("该邮箱已被使用，请选择另一个管理员邮箱") from None
        raise
    finally:
        engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["create-admin", "disable", "enable", "set-password", "reset-mfa"])
    parser.add_argument("email")
    arguments = parser.parse_args()
    try:
        password_hash = None
        if arguments.command in {"create-admin", "set-password"}:
            password = getpass("请输入新密码：")
            if message := password_policy_error(password):
                parser.error(message)
            if password != getpass("请再次输入密码："):
                parser.error("两次输入的密码须一致")
            password_hash = hash_password(password)
        manage(arguments.command, arguments.email, password_hash)
    except EmailNotValidError:
        parser.error('邮箱格式不正确，请检查后重试')
    except ValueError as exc:
        parser.error(str(exc))
    print("Account operation completed")


if __name__ == "__main__":
    main()
