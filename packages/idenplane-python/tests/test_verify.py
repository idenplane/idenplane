"""Tests for :mod:`idenplane.verify` (keys generated locally, no network)."""

from __future__ import annotations

import base64
import datetime
import hashlib
import hmac
import json
import time
from collections.abc import Iterator
from typing import Any

import pytest
import responses
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from idenplane import IdenplaneError
from idenplane.verify import (
    DEFAULT_JWKS_CACHE_TTL_SECONDS,
    DEFAULT_JWKS_REFRESH_INTERVAL_SECONDS,
    AuthorizationError,
    TokenExpiredError,
    TokenVerificationError,
    TokenVerifier,
    issuer_url,
)
from tests.verify_helpers import (
    AUDIENCE,
    ISSUER,
    FakeRealm,
    Signer,
    claims,
    ec_signer,
    ed_signer,
    rsa_signer,
)


@pytest.fixture
def realm() -> Iterator[FakeRealm]:
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        yield FakeRealm(mock)


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class TestValidTokens:
    def test_accepts_a_valid_token(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        result = TokenVerifier(ISSUER, audience=AUDIENCE).verify(s.sign(claims()))
        assert result.subject == "user-1"
        assert result.issuer == ISSUER
        assert result.audience == [AUDIENCE]
        assert result.authorized_party == AUDIENCE
        assert result.preferred_username == "alice"
        assert result["jti"] == "jti-1"
        assert result.get("missing", "x") == "x"
        assert result.expires_at is not None

    def test_scope_and_role_helpers(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        c = TokenVerifier(ISSUER, audience=AUDIENCE).verify(s.sign(claims()))
        assert c.scopes == ["openid", "profile", "orders:read"]
        assert c.has_scope("orders:read") and not c.has_scope("orders:write")
        assert c.has_all_scopes(["openid", "profile"])
        assert not c.has_all_scopes(["openid", "orders:write"])
        assert c.realm_roles == ["user", "admin"]
        assert c.has_realm_role("admin") and not c.has_realm_role("root")
        assert c.client_roles("billing") == ["viewer"]
        assert c.has_client_role("billing", "viewer")
        assert not c.has_client_role("billing", "editor")
        assert c.client_roles("unknown") == []

    @pytest.mark.parametrize("make", [ec_signer, ed_signer, lambda: rsa_signer("ps", "PS256")])
    def test_other_algorithms_and_an_audience_array(self, realm: FakeRealm, make: Any) -> None:
        s = realm.publish(make())
        v = TokenVerifier(ISSUER, audience=["orders-api", "other-api"])
        assert v.verify(s.sign(claims(aud=["x", "orders-api"]))).subject == "user-1"

    def test_without_audience_check(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        v = TokenVerifier(ISSUER, verify_audience=False)
        assert v.verify(s.sign(claims(aud="anyone"))).audience == ["anyone"]

    def test_a_token_without_kid_and_a_single_key(self, realm: FakeRealm) -> None:
        realm.publish(rsa_signer())
        s = rsa_signer(kid=None)
        assert TokenVerifier(ISSUER, audience=AUDIENCE).verify(s.sign(claims())).subject


class TestRefusedTokens:
    @pytest.mark.parametrize(
        "overrides",
        [
            {"iss": "https://evil.example/realms/test"},
            {"iss": ISSUER + "x"},
            {"aud": "another-client"},
            {"aud": None},
            {"exp": None},
            {"sub": None},
            {"iss": None},
            {"nbf": int(time.time()) + 120},
            {"iat": int(time.time()) + 120},
            {"typ": "ID"},
            {"typ": None},
        ],
    )
    def test_wrong_claims(self, realm: FakeRealm, overrides: dict[str, Any]) -> None:
        s = realm.publish(rsa_signer())
        with pytest.raises(TokenVerificationError) as info:
            TokenVerifier(ISSUER, audience=AUDIENCE).verify(s.sign(claims(**overrides)))
        assert not isinstance(info.value, TokenExpiredError)

    def test_expired(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        with pytest.raises(TokenExpiredError):
            TokenVerifier(ISSUER, audience=AUDIENCE).verify(
                s.sign(claims(exp=int(time.time()) - 120))
            )

    def test_leeway(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        now = int(time.time())
        expired, early = s.sign(claims(exp=now - 10)), s.sign(claims(nbf=now + 10))
        lenient = TokenVerifier(ISSUER, audience=AUDIENCE)
        lenient.verify(expired)
        lenient.verify(early)
        strict = TokenVerifier(ISSUER, audience=AUDIENCE, leeway=0)
        with pytest.raises(TokenExpiredError):
            strict.verify(expired)
        with pytest.raises(TokenVerificationError):
            strict.verify(early)

    def test_bad_signature(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        v = TokenVerifier(ISSUER, audience=AUDIENCE)
        forger = rsa_signer(index=1)  # another key, same kid
        with pytest.raises(TokenVerificationError):
            v.verify(forger.sign(claims()))
        head, _, sig = s.sign(claims()).split(".")
        _, body, _ = s.sign(claims(sub="admin")).split(".")
        with pytest.raises(TokenVerificationError):
            v.verify(f"{head}.{body}.{sig}")

    def test_alg_none(self, realm: FakeRealm) -> None:
        realm.publish(rsa_signer())
        header = _b64(json.dumps({"alg": "none", "kid": "k1", "typ": "JWT"}).encode())
        token = f"{header}.{_b64(json.dumps(claims()).encode())}."
        with pytest.raises(TokenVerificationError):
            TokenVerifier(ISSUER, audience=AUDIENCE).verify(token)

    def test_hs256_signed_with_the_public_key(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        v = TokenVerifier(ISSUER, audience=AUDIENCE)
        pub = s.key.public_key()
        pem = pub.public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        der = pub.public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        jwk_n = json.dumps(realm.keys[0]).encode()
        for secret in (pem, der, jwk_n):
            header = _b64(json.dumps({"alg": "HS256", "kid": "k1", "typ": "JWT"}).encode())
            signing_input = f"{header}.{_b64(json.dumps(claims()).encode())}"
            mac = hmac.new(secret, signing_input.encode(), hashlib.sha256).digest()
            with pytest.raises(TokenVerificationError):
                v.verify(f"{signing_input}.{_b64(mac)}")
        assert realm.jwks_fetches == 0  # refused before any key lookup

    def test_a_key_of_another_type_than_the_algorithm(self, realm: FakeRealm) -> None:
        realm.publish(rsa_signer())  # kid k1 is an RSA key
        es = Signer(kid="k1", alg="ES256", key=ec.generate_private_key(ec.SECP256R1()))
        with pytest.raises(TokenVerificationError):
            TokenVerifier(ISSUER, audience=AUDIENCE).verify(es.sign(claims()))

    def test_an_algorithm_outside_the_allowed_list(self, realm: FakeRealm) -> None:
        s = realm.publish(ec_signer())
        with pytest.raises(TokenVerificationError):
            TokenVerifier(ISSUER, audience=AUDIENCE, algorithms=["RS256"]).verify(s.sign(claims()))

    def test_oct_keys_in_the_jwks_are_ignored(self, realm: FakeRealm) -> None:
        realm.keys.append({"kty": "oct", "kid": "k1", "k": _b64(b"secret"), "alg": "HS256"})
        header = _b64(json.dumps({"alg": "HS256", "kid": "k1"}).encode())
        signing_input = f"{header}.{_b64(json.dumps(claims()).encode())}"
        mac = hmac.new(b"secret", signing_input.encode(), hashlib.sha256).digest()
        v = TokenVerifier(ISSUER, audience=AUDIENCE, algorithms=["RS256"])
        with pytest.raises(TokenVerificationError):
            v.verify(f"{signing_input}.{_b64(mac)}")

    @pytest.mark.parametrize("token", ["", "opaque", "a.b.c", "a.b", "...."])
    def test_garbage(self, realm: FakeRealm, token: str) -> None:
        realm.publish(rsa_signer())
        with pytest.raises(TokenVerificationError):
            TokenVerifier(ISSUER, audience=AUDIENCE).verify(token)

    def test_header_type(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        v = TokenVerifier(ISSUER, audience=AUDIENCE, header_type="at+jwt")
        with pytest.raises(TokenVerificationError):
            v.verify(s.sign(claims()))  # typ JWT
        assert v.verify(s.sign(claims(), {"typ": "application/AT+JWT"})).subject


class TestConfiguration:
    def test_audience_is_required(self) -> None:
        with pytest.raises(ValueError, match="audience"):
            TokenVerifier(ISSUER)
        with pytest.raises(ValueError, match="audience"):
            TokenVerifier(ISSUER, audience="")
        with pytest.raises(ValueError, match="audience"):
            TokenVerifier(ISSUER, audience=[])

    @pytest.mark.parametrize("alg", ["none", "HS256", "HS512", "RS1"])
    def test_symmetric_algorithms_are_refused(self, alg: str) -> None:
        with pytest.raises(ValueError, match="algorithms"):
            TokenVerifier(ISSUER, audience=AUDIENCE, algorithms=[alg])

    def test_https_is_required(self) -> None:
        with pytest.raises(ValueError, match="https"):
            TokenVerifier("http://auth.example.com/realms/test", audience=AUDIENCE)
        TokenVerifier("http://localhost:3000/realms/test", audience=AUDIENCE)
        TokenVerifier("http://auth.example.com/realms/t", audience="a", allow_insecure_http=True)

    def test_introspect_always_requires_introspection(self) -> None:
        with pytest.raises(ValueError, match="introspection"):
            TokenVerifier(ISSUER, audience=AUDIENCE, introspect_always=True)

    def test_discovery_must_name_the_issuer(self) -> None:
        with responses.RequestsMock() as mock:
            mock.add(
                responses.GET,
                f"{ISSUER}/.well-known/openid-configuration",
                json={"issuer": "https://evil.example/realms/test", "jwks_uri": "https://x/certs"},
            )
            with pytest.raises(IdenplaneError, match="issuer"):
                TokenVerifier(ISSUER, audience=AUDIENCE).load()

    def test_trailing_slash_and_issuer_url(self, realm: FakeRealm) -> None:
        realm.publish(rsa_signer())
        v = TokenVerifier(ISSUER + "/", audience=AUDIENCE)
        v.load()
        assert v.issuer == ISSUER
        assert issuer_url("https://auth.example.com/", "my realm") == (
            "https://auth.example.com/realms/my%20realm"
        )


class TestKeyRotation:
    def test_unknown_kid_refetches_with_a_rate_limit(self, realm: FakeRealm) -> None:
        old = realm.publish(rsa_signer("old"))
        v = TokenVerifier(ISSUER, audience=AUDIENCE)
        clock = [1000.0]
        v._clock = lambda: clock[0]
        v.verify(old.sign(claims()))
        assert realm.jwks_fetches == 1

        rotated = realm.publish(rsa_signer("new", index=1))
        clock[0] += DEFAULT_JWKS_REFRESH_INTERVAL_SECONDS
        assert v.verify(rotated.sign(claims())).subject == "user-1"
        assert realm.jwks_fetches == 2

        stranger = rsa_signer("stranger", index=2)
        for _ in range(5):
            with pytest.raises(TokenVerificationError):
                v.verify(stranger.sign(claims()))
        assert realm.jwks_fetches == 2  # rate-limited

        clock[0] += DEFAULT_JWKS_REFRESH_INTERVAL_SECONDS
        with pytest.raises(TokenVerificationError):
            v.verify(stranger.sign(claims()))
        assert realm.jwks_fetches == 3

        clock[0] += DEFAULT_JWKS_CACHE_TTL_SECONDS
        v.verify(old.sign(claims()))
        assert realm.jwks_fetches == 4  # the cache expired

    def test_unreachable_keys_are_not_a_token_error(self) -> None:
        with responses.RequestsMock() as mock:
            mock.add(
                responses.GET,
                f"{ISSUER}/.well-known/openid-configuration",
                json={"issuer": ISSUER, "jwks_uri": f"{ISSUER}/certs"},
            )
            mock.add(responses.GET, f"{ISSUER}/certs", status=503)
            v = TokenVerifier(ISSUER, audience=AUDIENCE)
            with pytest.raises(IdenplaneError) as info:
                v.verify(rsa_signer().sign(claims()))
            assert not isinstance(info.value, TokenVerificationError)
            with pytest.raises(AuthorizationError) as auth:
                v.authorize("Bearer " + rsa_signer().sign(claims()))
            assert auth.value.status_code == 503


def _certificate() -> bytes:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "client")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(1)
        .not_valid_before(now)
        .not_valid_after(now + datetime.timedelta(hours=1))
        .sign(key, hashes.SHA256())
    )
    return cert.public_bytes(serialization.Encoding.DER)


class TestCertificateBinding:
    def test_bound_tokens_need_their_certificate(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        cert = _certificate()
        x5t = _b64(hashlib.sha256(cert).digest())
        token = s.sign(claims(cnf={"x5t#S256": x5t}))
        v = TokenVerifier(ISSUER, audience=AUDIENCE)
        with pytest.raises(TokenVerificationError, match="without a client certificate"):
            v.verify(token)
        with pytest.raises(TokenVerificationError, match="another"):
            v.verify(token, certificate=_certificate())
        assert v.verify(token, certificate=cert).subject
        assert v.verify(token, certificate_thumbprint=x5t).subject


class TestIntrospection:
    def _handler(self, form: dict[str, str], auth: str | None) -> tuple[int, Any]:
        expected = "Basic " + base64.b64encode(b"my-api:s3cret").decode()
        if auth != expected:
            return 401, {"error": "invalid_client"}
        now = int(time.time())
        answers: dict[str, dict[str, Any]] = {
            "opaque-ok": {
                "active": True,
                "sub": "user-1",
                "iss": ISSUER,
                "aud": AUDIENCE,
                "exp": now + 60,
                "scope": "orders:read",
                "client_id": AUDIENCE,
            },
            "opaque-refresh": {"active": True, "token_type": "refresh_token", "exp": now + 60},
            "opaque-other-aud": {"active": True, "aud": "other", "exp": now + 60},
            "opaque-expired": {"active": True, "aud": AUDIENCE, "exp": now - 600},
        }
        return 200, answers.get(form.get("token", ""), {"active": False})

    def test_opaque_tokens_are_introspected(self, realm: FakeRealm) -> None:
        realm.publish(rsa_signer())
        realm.introspection = self._handler
        with pytest.raises(TokenVerificationError):
            TokenVerifier(ISSUER, audience=AUDIENCE).verify("opaque-ok")

        v = TokenVerifier(
            ISSUER,
            audience=AUDIENCE,
            introspection_client_id="my-api",
            introspection_client_secret="s3cret",
        )
        c = v.verify("opaque-ok")
        assert c.subject == "user-1" and c.has_scope("orders:read")
        assert c.authorized_party == AUDIENCE and "active" not in c.raw
        for token in ("opaque-inactive", "opaque-refresh", "opaque-other-aud"):
            with pytest.raises(TokenVerificationError):
                v.verify(token)
        with pytest.raises(TokenExpiredError):
            v.verify("opaque-expired")
        assert v.introspect("opaque-ok").subject == "user-1"

        wrong = TokenVerifier(
            ISSUER,
            audience=AUDIENCE,
            introspection_client_id="my-api",
            introspection_client_secret="wrong",
        )
        with pytest.raises(IdenplaneError) as info:
            wrong.verify("opaque-ok")
        assert not isinstance(info.value, TokenVerificationError)

    def test_introspect_always_refuses_revoked_jwts(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        active = [True]

        def handler(form: dict[str, str], _auth: str | None) -> tuple[int, Any]:
            assert form["token_type_hint"] == "access_token"
            return 200, {"active": active[0], "aud": AUDIENCE}

        realm.introspection = handler
        v = TokenVerifier(
            ISSUER,
            audience=AUDIENCE,
            introspection_client_id="my-api",
            introspection_client_secret="s3cret",
            introspect_always=True,
        )
        token = s.sign(claims())
        assert v.verify(token).subject == "user-1"
        active[0] = False
        with pytest.raises(TokenVerificationError, match="not active"):
            v.verify(token)

    def test_introspect_needs_a_client(self) -> None:
        with pytest.raises(ValueError):
            TokenVerifier(ISSUER, audience=AUDIENCE).introspect("x")


class TestAuthorize:
    def test_statuses(self, realm: FakeRealm) -> None:
        s = realm.publish(rsa_signer())
        v = TokenVerifier(ISSUER, audience=AUDIENCE)
        token = s.sign(claims())

        assert v.authorize(f"Bearer {token}").subject == "user-1"
        assert v.authorize([f"bearer {token}"]).subject == "user-1"

        cases: list[tuple[Any, dict[str, Any], int, str | None]] = [
            (None, {}, 401, "Bearer"),
            ([], {}, 401, "Bearer"),
            ("Basic dXNlcjpwYXNz", {}, 401, "Bearer"),
            ("Bearer ", {}, 400, 'Bearer error="invalid_request"'),
            ("Bearer a b", {}, 400, 'Bearer error="invalid_request"'),
            ([f"Bearer {token}"] * 2, {}, 400, 'Bearer error="invalid_request"'),
            ("Bearer not-a-jwt", {}, 401, 'Bearer error="invalid_token"'),
            (f"Bearer {s.sign(claims(aud='other'))}", {}, 401, 'Bearer error="invalid_token"'),
            (
                f"Bearer {token}",
                {"scopes": ["orders:write"]},
                403,
                'Bearer error="insufficient_scope"',
            ),
            (f"Bearer {token}", {"realm_roles": ["root"]}, 403, None),
            (f"Bearer {token}", {"client_roles": {"billing": ["editor"]}}, 403, None),
            (f"Bearer {token}", {"client_roles": {"shop": ["viewer"]}}, 403, None),
        ]
        for header, requirements, status, challenge in cases:
            with pytest.raises(AuthorizationError) as info:
                v.authorize(header, **requirements)
            assert info.value.status_code == status, header
            if challenge is None:
                assert info.value.www_authenticate is None
            else:
                assert (info.value.www_authenticate or "").startswith(challenge)

        insufficient = pytest.raises(AuthorizationError)
        with insufficient as info:
            v.authorize(f"Bearer {token}", scopes=["orders:read", "orders:write"])
        assert 'scope="orders:read orders:write"' in (info.value.www_authenticate or "")
        assert info.value.to_dict()["error"] == "insufficient_scope"

        expired = s.sign(claims(exp=int(time.time()) - 600))
        with pytest.raises(AuthorizationError) as info:
            v.authorize(f"Bearer {expired}")
        assert "expired" in (info.value.www_authenticate or "")

        ok = v.authorize(
            f"Bearer {token}",
            scopes=["orders:read"],
            realm_roles=["admin"],
            client_roles={"billing": ["viewer"]},
        )
        assert ok.subject == "user-1"
