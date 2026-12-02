"""Tests for the FastAPI and Flask integrations of :mod:`idenplane.verify`."""

# No `from __future__ import annotations`: FastAPI reads the Annotated
# dependencies below from the signatures at runtime, and they are local names.

import time
from collections.abc import Iterator
from typing import Annotated, Any

import pytest
import responses

from idenplane.verify import AccessTokenClaims, TokenVerifier
from tests.verify_helpers import AUDIENCE, ISSUER, FakeRealm, Signer, claims, rsa_signer

fastapi = pytest.importorskip("fastapi")
flask = pytest.importorskip("flask")

from fastapi.testclient import TestClient  # noqa: E402

from idenplane.integrations.fastapi import require_token as fastapi_require_token  # noqa: E402
from idenplane.integrations.flask import current_claims  # noqa: E402
from idenplane.integrations.flask import require_token as flask_require_token  # noqa: E402


@pytest.fixture
def realm() -> Iterator[tuple[FakeRealm, Signer, TokenVerifier]]:
    # TestClient talks to the app in-process (httpx), so only the realm's
    # requests (made with requests) are mocked.
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        r = FakeRealm(mock)
        s = r.publish(rsa_signer())
        yield r, s, TokenVerifier(ISSUER, audience=AUDIENCE)


def _fastapi_app(verifier: TokenVerifier) -> Any:
    app = fastapi.FastAPI()
    any_token = Annotated[AccessTokenClaims, fastapi.Depends(fastapi_require_token(verifier))]
    orders_read = Annotated[
        AccessTokenClaims, fastapi.Depends(fastapi_require_token(verifier, scopes=["orders:read"]))
    ]
    orders_write = Annotated[
        AccessTokenClaims, fastapi.Depends(fastapi_require_token(verifier, scopes=["orders:write"]))
    ]
    root_role = Annotated[
        AccessTokenClaims, fastapi.Depends(fastapi_require_token(verifier, realm_roles=["root"]))
    ]
    billing_viewer = Annotated[
        AccessTokenClaims,
        fastapi.Depends(fastapi_require_token(verifier, client_roles={"billing": ["viewer"]})),
    ]

    @app.get("/me")
    def me(c: any_token) -> dict[str, Any]:
        return {"sub": c.subject}

    @app.get("/orders")
    def orders(c: orders_read) -> dict[str, Any]:
        return {"sub": c.subject}

    @app.post("/orders")
    def create_order(c: orders_write) -> dict[str, Any]:
        return {"sub": c.subject}

    @app.get("/admin")
    def admin(c: root_role) -> dict[str, Any]:
        return {"sub": c.subject}

    @app.get("/billing")
    def billing(c: billing_viewer) -> dict[str, Any]:
        return {"sub": c.subject}

    return app


class TestFastAPI:
    def test_routes(self, realm: tuple[FakeRealm, Signer, TokenVerifier]) -> None:
        _, s, verifier = realm
        client = TestClient(_fastapi_app(verifier))
        auth = {"Authorization": f"Bearer {s.sign(claims())}"}

        assert client.get("/me", headers=auth).json() == {"sub": "user-1"}
        assert client.get("/orders", headers=auth).status_code == 200
        assert client.get("/billing", headers=auth).status_code == 200

        res = client.get("/me")
        assert res.status_code == 401
        assert res.headers["WWW-Authenticate"] == "Bearer"

        bad = {"Authorization": f"Bearer {s.sign(claims(aud='other'))}"}
        res = client.get("/me", headers=bad)
        assert res.status_code == 401
        assert res.headers["WWW-Authenticate"].startswith('Bearer error="invalid_token"')
        assert res.json()["detail"]["error"] == "invalid_token"

        expired = {"Authorization": f"Bearer {s.sign(claims(exp=int(time.time()) - 600))}"}
        assert client.get("/me", headers=expired).status_code == 401

        res = client.get("/me", headers={"Authorization": "Bearer a b"})
        assert res.status_code == 400

        res = client.post("/orders", headers=auth)
        assert res.status_code == 403
        assert 'error="insufficient_scope"' in res.headers["WWW-Authenticate"]
        assert 'scope="orders:write"' in res.headers["WWW-Authenticate"]

        res = client.get("/admin", headers=auth)
        assert res.status_code == 403
        assert "WWW-Authenticate" not in res.headers


def _flask_app(verifier: TokenVerifier) -> Any:
    app = flask.Flask(__name__)

    @app.get("/me")
    @flask_require_token(verifier)
    def me() -> dict[str, Any]:
        return {"sub": current_claims().subject}

    @app.post("/orders")
    @flask_require_token(verifier, scopes=["orders:write"])
    def create_order() -> dict[str, Any]:
        return {"sub": current_claims().subject}

    @app.get("/admin")
    @flask_require_token(verifier, realm_roles=["admin"], client_roles={"billing": ["editor"]})
    def admin() -> dict[str, Any]:
        return {}

    @app.get("/open")
    def open_route() -> dict[str, Any]:
        current_claims()
        return {}

    return app


class TestFlask:
    def test_routes(self, realm: tuple[FakeRealm, Signer, TokenVerifier]) -> None:
        _, s, verifier = realm
        app = _flask_app(verifier)
        client = app.test_client()
        auth = {"Authorization": f"Bearer {s.sign(claims())}"}

        res = client.get("/me", headers=auth)
        assert res.status_code == 200 and res.get_json() == {"sub": "user-1"}

        res = client.get("/me")
        assert res.status_code == 401
        assert res.headers["WWW-Authenticate"] == "Bearer"
        assert res.get_json()["error"] == "unauthorized"

        res = client.get("/me", headers={"Authorization": f"Bearer {s.sign(claims(typ='ID'))}"})
        assert res.status_code == 401
        assert res.headers["WWW-Authenticate"].startswith('Bearer error="invalid_token"')
        assert res.headers["Cache-Control"] == "no-store"

        res = client.post("/orders", headers=auth)
        assert res.status_code == 403
        assert 'error="insufficient_scope"' in res.headers["WWW-Authenticate"]

        res = client.get("/admin", headers=auth)
        assert res.status_code == 403
        assert res.get_json()["error"] == "forbidden"

        app.testing = True
        with pytest.raises(RuntimeError, match="require_token"):
            client.get("/open")
