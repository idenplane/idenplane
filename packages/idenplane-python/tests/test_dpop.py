"""RFC 9449 proof validation through the resource-server verifier."""

from __future__ import annotations

import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import jwt
import pytest
import responses

from idenplane import AuthorizationError, MemoryDPoPReplayCache, TokenVerificationError, TokenVerifier
from tests.verify_helpers import (
    AUDIENCE,
    ISSUER,
    FakeRealm,
    Signer,
    claims,
    dpop_hash,
    dpop_proof,
    dpop_thumbprint,
    ec_signer,
    ed_signer,
    rsa_signer,
)

URL = "https://api.example.com/orders/%2Fone?limit=1"


@pytest.fixture
def realm() -> Iterator[tuple[FakeRealm, Signer]]:
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        fake = FakeRealm(mock)
        yield fake, fake.publish(rsa_signer())


def _authorize(verifier: TokenVerifier, token: str, proof: str | list[str] | None) -> str | None:
    return verifier.authorize(f"dPoP {token}", dpop_proof=proof, method="GET", url=URL).subject


@pytest.mark.parametrize("make_key", [ec_signer, ed_signer, rsa_signer])
def test_valid_proof_and_replay(realm: tuple[FakeRealm, Signer], make_key: Any) -> None:
    _, issuer = realm
    key = make_key()
    token = issuer.sign(claims(cnf={"jkt": dpop_thumbprint(key)}))
    verifier = TokenVerifier(ISSUER, audience=AUDIENCE, dpop=True)

    # Case, default port, percent escapes, query and fragment normalization.
    proof = dpop_proof(key, token, "https://API.example.com:443/ord%65rs/%2fone?other=2#part")
    assert _authorize(verifier, token, proof) == "user-1"
    with pytest.raises(AuthorizationError, match="already been used") as error:
        _authorize(verifier, token, proof)
    assert error.value.status_code == 401
    assert error.value.headers["WWW-Authenticate"].startswith('DPoP error="invalid_dpop_proof"')
    assert 'algs="ES256 ' in error.value.headers["WWW-Authenticate"]

    assert _authorize(verifier, token, dpop_proof(key, token, URL)) == "user-1"


@pytest.mark.parametrize(
    ("overrides", "reason"),
    [
        ({"htm": "POST"}, "htm"),
        ({"htm": "get"}, "htm"),
        ({"htu": "https://api.example.com/orders//one"}, "htu"),
        ({"htu": "https://other.example.com/orders/%2Fone"}, "htu"),
        ({"iat": 1}, "iat"),
        ({"iat": "1"}, "iat"),
        ({"iat": True}, "iat"),
        ({"jti": ""}, "jti"),
        ({"ath": "wrong-hash"}, "ath"),
    ],
)
def test_invalid_claims(
    realm: tuple[FakeRealm, Signer], overrides: dict[str, Any], reason: str
) -> None:
    _, issuer = realm
    key = ec_signer()
    token = issuer.sign(claims(cnf={"jkt": dpop_thumbprint(key)}))
    verifier = TokenVerifier(ISSUER, audience=AUDIENCE, dpop=True)
    proof = dpop_proof(key, token, URL, **overrides)
    with pytest.raises(AuthorizationError, match=reason) as error:
        _authorize(verifier, token, proof)
    assert error.value.error == "invalid_dpop_proof"


def test_invalid_headers_and_signature(realm: tuple[FakeRealm, Signer]) -> None:
    _, issuer = realm
    key = ec_signer()
    token = issuer.sign(claims(cnf={"jkt": dpop_thumbprint(key)}))
    verifier = TokenVerifier(ISSUER, audience=AUDIENCE, dpop=True)
    proof = dpop_proof(key, token, URL)
    invalid = [
        None,
        [proof, proof],
        f"{proof}, {proof}",
        dpop_proof(key, token, URL, headers={"typ": "JWT"}),
        dpop_proof(key, token, URL, headers={"jwk": {**key.public_jwk(), "d": "private"}}),
        dpop_proof(ec_signer(), token, URL, headers={"jwk": key.public_jwk()}),
        jwt.encode({}, "x" * 32, algorithm="HS256", headers={"typ": "dpop+jwt"}),
    ]
    for value in invalid:
        with pytest.raises(AuthorizationError) as error:
            _authorize(verifier, token, value)
        assert error.value.error == "invalid_dpop_proof"


def test_scheme_and_binding(realm: tuple[FakeRealm, Signer]) -> None:
    _, issuer = realm
    key = ec_signer()
    bound = issuer.sign(claims(cnf={"jkt": dpop_thumbprint(key)}))
    plain = issuer.sign(claims())
    verifier = TokenVerifier(ISSUER, audience=AUDIENCE, dpop=True)
    disabled = TokenVerifier(ISSUER, audience=AUDIENCE)

    for v, challenge in ((verifier, "DPoP"), (disabled, "Bearer")):
        assert v.authorize(f"Bearer {plain}").subject == "user-1"
        with pytest.raises(AuthorizationError) as error:
            v.authorize(f"Bearer {bound}", dpop_proof=dpop_proof(key, bound, URL))
        assert error.value.headers["WWW-Authenticate"].startswith(f'{challenge} error="invalid_token"')
        with pytest.raises(TokenVerificationError):
            v.verify(bound)
    with pytest.raises(AuthorizationError, match="another DPoP key") as error:
        _authorize(verifier, bound, dpop_proof(ec_signer(), bound, URL))
    assert error.value.error == "invalid_token"
    with pytest.raises(AuthorizationError, match="binding"):
        _authorize(verifier, plain, dpop_proof(key, plain, URL))
    with pytest.raises(AuthorizationError) as error:
        _authorize(disabled, bound, dpop_proof(key, bound, URL))
    assert error.value.headers["WWW-Authenticate"] == "Bearer"


def test_introspection_validates_binding_once(realm: tuple[FakeRealm, Signer]) -> None:
    fake, issuer = realm
    key = ec_signer()
    cnf = {"jkt": dpop_thumbprint(key)}
    fake.introspection = lambda *_: (200, {"active": True, "token_type": "DPoP", **claims(cnf=cnf)})
    verifier = TokenVerifier(
        ISSUER, audience=AUDIENCE, introspection_client_id="api", dpop=True, introspect_always=True
    )
    with pytest.raises(TokenVerificationError):
        verifier.introspect("opaque")
    with pytest.raises(AuthorizationError, match="requires the DPoP"):
        verifier.authorize("Bearer opaque")
    token = issuer.sign(claims(cnf=cnf))
    for value in ("opaque", token):
        assert _authorize(verifier, value, dpop_proof(key, value, URL)) == "user-1"
    fake.introspection = lambda *_: (200, {"active": True, "token_type": "DPoP", **claims()})
    with pytest.raises(AuthorizationError, match="binding"):
        _authorize(verifier, "opaque", dpop_proof(key, "opaque", URL))


def test_shared_cache_keeps_the_full_future_proof_window(realm: tuple[FakeRealm, Signer]) -> None:
    class Cache:
        def __init__(self) -> None:
            self.deadline = 0.0
            self.memory = MemoryDPoPReplayCache()

        def claim(self, thumbprint: str, jti: str, expires_at: float) -> bool:
            self.deadline = expires_at
            return self.memory.claim(thumbprint, jti, expires_at)

    _, issuer = realm
    cache = Cache()
    key = ec_signer()
    token = issuer.sign(claims(cnf={"jkt": dpop_thumbprint(key)}))
    one = TokenVerifier(ISSUER, audience=AUDIENCE, dpop=True, dpop_replay_cache=cache)
    two = TokenVerifier(ISSUER, audience=AUDIENCE, dpop=True, dpop_replay_cache=cache)
    issued = time.time() + 30
    proof = dpop_proof(key, token, URL, iat=issued)
    assert _authorize(one, token, proof) == "user-1"
    assert cache.deadline == issued + 60
    with pytest.raises(AuthorizationError, match="already been used"):
        _authorize(two, token, proof)


def test_memory_cache_claim_is_atomic() -> None:
    cache = MemoryDPoPReplayCache()
    deadline = time.time() + 60

    def claim(_: int) -> bool:
        return cache.claim("key", "proof", deadline)

    with ThreadPoolExecutor(max_workers=8) as pool:
        assert sum(pool.map(claim, range(32))) == 1
    assert cache.claim("other-key", "proof", deadline)


def test_dpop_preserves_certificate_binding(realm: tuple[FakeRealm, Signer]) -> None:
    _, issuer = realm
    key = ec_signer()
    certificate = "certificate DER"
    cnf = {"jkt": dpop_thumbprint(key), "x5t#S256": dpop_hash(certificate)}
    token = issuer.sign(claims(cnf=cnf))
    verifier = TokenVerifier(ISSUER, audience=AUDIENCE, dpop=True)
    proof = dpop_proof(key, token, URL)
    with pytest.raises(AuthorizationError) as error:
        _authorize(verifier, token, proof)
    assert error.value.error == "invalid_token"
    assert verifier.authorize(
        f"DPoP {token}", dpop_proof=proof, method="GET", url=URL, certificate=certificate.encode()
    ).subject == "user-1"


def test_replay_cache_failure_refuses_request(realm: tuple[FakeRealm, Signer]) -> None:
    class UnavailableCache:
        def claim(self, thumbprint: str, jti: str, expires_at: float) -> bool:
            raise OSError("cache offline")

    _, issuer = realm
    key = ec_signer()
    token = issuer.sign(claims(cnf={"jkt": dpop_thumbprint(key)}))
    verifier = TokenVerifier(
        ISSUER, audience=AUDIENCE, dpop=True, dpop_replay_cache=UnavailableCache()
    )
    with pytest.raises(AuthorizationError) as error:
        _authorize(verifier, token, dpop_proof(key, token, URL))
    assert error.value.status_code == 503
    assert error.value.www_authenticate is None
