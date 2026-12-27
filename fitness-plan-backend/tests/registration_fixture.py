from unittest.mock import patch

from pydantic import SecretStr


def request_code(client, email, purpose="register"):
    settings = client.app.state.settings
    with (
        patch.object(settings, "smtp_username", "sender@example.com"),
        patch.object(settings, "smtp_password", SecretStr("fixture-mail-password")),
        patch("app.services.registration.deliver") as delivery,
    ):
        response = client.post(f"/auth/{purpose}/code", json={"email": email})
    assert response.status_code == 202, response.text
    return delivery.call_args.args[2]


def register_user(client, email, password):
    return client.post("/auth/register", json={
        "email": email, "password": password, "code": request_code(client, email),
    })
