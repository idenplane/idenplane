"""A fake realm for the verifier tests: keys generated here, HTTP mocked
with ``responses`` (no network)."""

from __future__ import annotations

import base64
import functools
import hashlib
import json
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs

import jwt
import responses
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, rsa
from jwt.algorithms import ECAlgorithm, OKPAlgorithm, RSAAlgorithm

ISSUER = "https://auth.example.com/realms/test"
AUDIENCE = "my-spa"
JWKS_URI = f"{ISSUER}/protocol/openid-connect/certs"
INTROSPECTION_URI = f"{ISSUER}/protocol/openid-connect/token/introspect"


@dataclass
class Signer:
    kid: str | None
    alg: str
    key: Any

    def public_jwk(self) -> dict[str, Any]:
        pub = self.key.public_key()
        if self.alg.startswith(("RS", "PS")):
            jwk = RSAAlgorithm.to_jwk(pub, as_dict=True)
        elif self.alg.startswith("ES"):
            jwk = ECAlgorithm.to_jwk(pub, as_dict=True)
        else:
            jwk = OKPAlgorithm.to_jwk(pub, as_dict=True)
        jwk.update({"alg": self.alg, "use": "sig"})
        if self.kid:
            jwk["kid"] = self.kid
        return jwk

    def sign(self, claims: dict[str, Any], headers: dict[str, Any] | None = None) -> str:
        h: dict[str, Any] = {"typ": "JWT"}
        if self.kid:
            h["kid"] = self.kid
        h.update(headers or {})
        return jwt.encode(claims, self.key, algorithm=self.alg, headers=h)


@functools.cache
def _rsa_key(index: int) -> rsa.RSAPrivateKey:
    # Generating RSA keys is slow: each index is generated once per run.
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def rsa_signer(kid: str | None = "k1", alg: str = "RS256", *, index: int = 0) -> Signer:
    """An RSA signer; a different ``index`` is a different key."""
    return Signer(kid=kid, alg=alg, key=_rsa_key(index))


def ec_signer(kid: str = "ec") -> Signer:
    return Signer(kid=kid, alg="ES256", key=ec.generate_private_key(ec.SECP256R1()))


def ed_signer(kid: str = "ed") -> Signer:
    return Signer(kid=kid, alg="EdDSA", key=ed25519.Ed25519PrivateKey.generate())


def dpop_hash(value: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(value.encode()).digest()).decode().rstrip("=")


def dpop_thumbprint(signer: Signer) -> str:
    jwk = signer.public_jwk()
    members = {
        "EC": ("crv", "kty", "x", "y"),
        "OKP": ("crv", "kty", "x"),
        "RSA": ("e", "kty", "n"),
    }
    return dpop_hash(json.dumps({k: jwk[k] for k in members[jwk["kty"]]}, separators=(",", ":")))


def dpop_proof(
    signer: Signer, token: str, url: str, *, headers: dict[str, Any] | None = None, **overrides: Any
) -> str:
    return signer.sign(
        {
            "jti": uuid.uuid4().hex,
            "iat": time.time(),
            "htm": "GET",
            "htu": url,
            "ath": dpop_hash(token),
            **overrides,
        },
        {"typ": "dpop+jwt", "jwk": signer.public_jwk(), **(headers or {})},
    )


def claims(**overrides: Any) -> dict[str, Any]:
    now = int(time.time())
    c: dict[str, Any] = {
        "iss": ISSUER,
        "sub": "user-1",
        "aud": AUDIENCE,
        "exp": now + 300,
        "iat": now,
        "jti": "jti-1",
        "typ": "Bearer",
        "azp": AUDIENCE,
        "scope": "openid profile orders:read",
        "realm_access": {"roles": ["user", "admin"]},
        "resource_access": {"billing": {"roles": ["viewer"]}},
        "preferred_username": "alice",
    }
    for k, v in overrides.items():
        if v is None:
            c.pop(k, None)
        else:
            c[k] = v
    return c


@dataclass
class FakeRealm:
    """Registers discovery, JWKS and introspection on a ``responses`` mock."""

    mock: responses.RequestsMock
    keys: list[dict[str, Any]] = field(default_factory=list)
    jwks_fetches: int = 0
    introspection: Callable[[dict[str, str], str | None], tuple[int, Any]] | None = None

    def __post_init__(self) -> None:
        self.mock.add(
            responses.GET,
            f"{ISSUER}/.well-known/openid-configuration",
            json={
                "issuer": ISSUER,
                "jwks_uri": JWKS_URI,
                "introspection_endpoint": INTROSPECTION_URI,
            },
        )
        self.mock.add_callback(responses.GET, JWKS_URI, callback=self._jwks)
        self.mock.add_callback(responses.POST, INTROSPECTION_URI, callback=self._introspect)

    def publish(self, signer: Signer) -> Signer:
        self.keys.append(signer.public_jwk())
        return signer

    def _jwks(self, _request: Any) -> tuple[int, dict[str, str], str]:
        self.jwks_fetches += 1
        return 200, {"Content-Type": "application/json"}, json.dumps({"keys": self.keys})

    def _introspect(self, request: Any) -> tuple[int, dict[str, str], str]:
        form = {k: v[0] for k, v in parse_qs(request.body or "").items()}
        status, body = (200, {"active": False})
        if self.introspection is not None:
            status, body = self.introspection(form, request.headers.get("Authorization"))
        return status, {"Content-Type": "application/json"}, json.dumps(body)
