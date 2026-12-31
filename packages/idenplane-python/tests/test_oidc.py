"""What tests/test_django.py does not reach of ``idenplane.oidc``."""

from __future__ import annotations

import json

import pytest

from idenplane.oidc import (
    ACR_MFA,
    ACR_PASSWORD,
    ACR_WEBAUTHN,
    OIDCClient,
    SignInError,
    SignInRequest,
    satisfies_acr,
)

from .verify_helpers import ISSUER


@pytest.mark.parametrize(
    ("acr", "required", "expected"),
    [
        (ACR_MFA, ACR_PASSWORD, True),
        (ACR_MFA, ACR_MFA, True),
        (ACR_WEBAUTHN, ACR_MFA, True),
        (ACR_PASSWORD, ACR_MFA, False),
        (None, ACR_PASSWORD, False),
        ("urn:example:gold", ACR_PASSWORD, False),
        (ACR_WEBAUTHN, "urn:example:gold", False),
        ("urn:example:gold", "urn:example:gold", True),
    ],
)
def test_satisfies_acr(acr: str | None, required: str, expected: bool) -> None:
    assert satisfies_acr(acr, required) is expected


def test_refuses_unsafe_settings() -> None:
    with pytest.raises(ValueError, match="client_id"):
        OIDCClient(ISSUER, "")
    with pytest.raises(ValueError, match="openid"):
        OIDCClient(ISSUER, "shop", scopes=["profile"])
    with pytest.raises(ValueError, match="openid"):
        OIDCClient(ISSUER, "shop", scopes="openid")
    with pytest.raises(ValueError):
        OIDCClient("http://auth.example.com/realms/test", "shop")


def test_a_request_survives_the_session_and_hides_its_secrets() -> None:
    request = SignInRequest("u", "state-1", "nonce-1", "verifier-1", "https://app.example/cb")
    assert SignInRequest(**json.loads(json.dumps(request.to_dict()))) == request
    assert "nonce-1" not in repr(request) and "verifier-1" not in repr(request)


def test_a_missing_state_or_code_is_refused_without_a_request_to_the_server() -> None:
    client = OIDCClient(ISSUER, "shop")
    request = SignInRequest("u", "state-1", "nonce-1", "verifier-1", "https://app.example/cb")
    for params, error in (
        ({"code": "c"}, "invalid_state"),
        ({"code": "c", "state": "é"}, "invalid_state"),
        ({"state": "state-1"}, "invalid_request"),
        ({"state": "state-1", "error": "login_required"}, "login_required"),
    ):
        with pytest.raises(SignInError) as refused:
            client.complete(request, params)
        assert refused.value.error == error
