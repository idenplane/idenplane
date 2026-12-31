"""A minimal Django project for the integration's tests, and a fake realm that
answers its token requests."""

from __future__ import annotations

import base64
import hashlib
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlsplit

import django
import responses
from django.conf import settings

from .verify_helpers import ISSUER, JWKS_URI, Signer, rsa_signer

CLIENT_ID = "shop"
AUTH_URI = f"{ISSUER}/protocol/openid-connect/auth"
TOKEN_URI = f"{ISSUER}/protocol/openid-connect/token"
LOGOUT_URI = f"{ISSUER}/protocol/openid-connect/logout"
LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout"

IDENPLANE = {
    "ISSUER": ISSUER,
    "CLIENT_ID": CLIENT_ID,
    "CLIENT_SECRET": "example-secret",
    "ROLE_PERMISSIONS": {
        "editor": ["auth.change_group"],
        ("shop", "manager"): ["auth.delete_group"],
    },
}


def configure() -> None:
    """Configure Django once per process."""
    if settings.configured:
        return
    settings.configure(
        SECRET_KEY="django-test-example",
        ALLOWED_HOSTS=["testserver", "localhost"],
        DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}},
        INSTALLED_APPS=[
            "django.contrib.auth",
            "django.contrib.contenttypes",
            "django.contrib.sessions",
            "idenplane.integrations.django",
        ],
        MIDDLEWARE=[
            "django.contrib.sessions.middleware.SessionMiddleware",
            "django.middleware.csrf.CsrfViewMiddleware",
            "django.contrib.auth.middleware.AuthenticationMiddleware",
            "idenplane.integrations.django.middleware.SignInMiddleware",
        ],
        AUTHENTICATION_BACKENDS=[
            "idenplane.integrations.django.backends.IdenplaneBackend",
        ],
        TEMPLATES=[
            {"BACKEND": "django.template.backends.django.DjangoTemplates", "APP_DIRS": True}
        ],
        ROOT_URLCONF="tests.django_urls",
        LOGIN_URL="idenplane:login",
        LOGIN_REDIRECT_URL="/",
        STATIC_URL="static/",
        USE_TZ=True,
        IDENPLANE=IDENPLANE,
    )
    django.setup()


@contextmanager
def test_database() -> Iterator[None]:
    """What Django's own test runner sets up."""
    from django.test import utils

    utils.setup_test_environment()
    databases = utils.setup_databases(verbosity=0, interactive=False)
    try:
        yield
    finally:
        utils.teardown_databases(databases, verbosity=0)
        utils.teardown_test_environment()


@dataclass
class SignInRealm:
    """The realm's endpoints a web application uses."""

    mock: responses.RequestsMock
    signer: Signer = field(default_factory=rsa_signer)
    #: Changes to the tokens the next code gives.
    id_claims: dict[str, Any] = field(default_factory=dict)
    access_claims: dict[str, Any] = field(default_factory=dict)
    id_signer: Signer | None = None
    codes: dict[str, dict[str, str]] = field(default_factory=dict)
    token_requests: list[dict[str, str]] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.mock.add(
            responses.GET,
            f"{ISSUER}/.well-known/openid-configuration",
            json={
                "issuer": ISSUER,
                "jwks_uri": JWKS_URI,
                "authorization_endpoint": AUTH_URI,
                "token_endpoint": TOKEN_URI,
                "end_session_endpoint": LOGOUT_URI,
            },
        )
        self.mock.add(responses.GET, JWKS_URI, json={"keys": [self.signer.public_jwk()]})
        self.mock.add_callback(responses.POST, TOKEN_URI, callback=self._token)

    def approve(self, url: str) -> dict[str, str]:
        """The user signs in at ``url``: the parameters of the callback."""
        query = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        code = uuid.uuid4().hex
        self.codes[code] = query
        return {"code": code, "state": query["state"], "iss": ISSUER}

    def _token(self, request: Any) -> tuple[int, dict[str, str], str]:
        form = {k: v[0] for k, v in parse_qs(request.body).items()}
        self.token_requests.append(form)
        query = self.codes.pop(form["code"], None)
        verifier = hashlib.sha256(form.get("code_verifier", "").encode()).digest()
        challenge = base64.urlsafe_b64encode(verifier).rstrip(b"=").decode()
        if (
            query is None
            or query["code_challenge"] != challenge
            or query["redirect_uri"] != form["redirect_uri"]
        ):
            return 400, {}, '{"error": "invalid_grant"}'
        now = int(time.time())
        common = {"iss": ISSUER, "sub": "user-1", "aud": CLIENT_ID, "azp": CLIENT_ID}
        common |= {"iat": now, "exp": now + 300, "sid": "sid-1"}
        id_claims = {
            **common,
            "typ": "ID",
            "nonce": query["nonce"],
            "auth_time": now,
            "acr": "urn:idenplane:acr:password",
            "preferred_username": "alice",
            "given_name": "Alice",
            "email": "alice@example.com",
            "email_verified": True,
            **self.id_claims,
        }
        access_claims = {**common, "typ": "Bearer", **self.access_claims}
        id_token = (self.id_signer or self.signer).sign(_present(id_claims))
        access_token = self.signer.sign(_present(access_claims))
        return 200, {}, f'{{"id_token": "{id_token}", "access_token": "{access_token}"}}'

    def logout_token(self, *, header: str = "logout+jwt", **changes: Any) -> str:
        now = int(time.time())
        claims = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "sub": "user-1",
            "sid": "sid-1",
            "iat": now,
            "exp": now + 120,
            "jti": uuid.uuid4().hex,
            "events": {LOGOUT_EVENT: {}},
            **changes,
        }
        return self.signer.sign(_present(claims), {"typ": header})


def _present(claims: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in claims.items() if v is not None}


@contextmanager
def sign_in_realm() -> Iterator[SignInRealm]:
    from idenplane.integrations.django.conf import oidc_client

    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        oidc_client.cache_clear()
        yield SignInRealm(mock)
        oidc_client.cache_clear()
