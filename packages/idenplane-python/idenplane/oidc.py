"""Browser sign-in for web applications (OpenID Connect relying party).

:class:`OIDCClient` runs the Authorization Code flow with PKCE against an
Idenplane realm. It is framework-neutral: it builds the URL to send the
browser to and checks what comes back, and the application keeps the pending
:class:`SignInRequest` in the browser's session in between. For Django use
:mod:`idenplane.integrations.django`, which does all of it.

::

    client = OIDCClient(
        "https://auth.example.com/realms/my-realm",
        client_id="my-app",
        client_secret=SECRET,
    )

    request = client.begin("https://app.example.com/callback")
    session["pending"] = request.to_dict()          # then redirect to request.url

    request = SignInRequest(**session.pop("pending"))
    result = client.complete(request, query_params)  # raises SignInError
    result.subject, result.claims, result.roles
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any
from urllib.parse import quote, urlencode, urlsplit

import requests

from idenplane.exceptions import IdenplaneError
from idenplane.verify import (
    ACCESS_TOKEN_TYPE,
    DEFAULT_LEEWAY_SECONDS,
    AccessTokenClaims,
    TokenVerificationError,
    TokenVerifier,
    _audience_list,
)

__all__ = [
    "ACR_MFA",
    "ACR_PASSWORD",
    "ACR_WEBAUTHN",
    "DEFAULT_SCOPES",
    "LogoutToken",
    "OIDCClient",
    "SignInError",
    "SignInRequest",
    "SignInResult",
    "satisfies_acr",
]

#: The assurance levels of a sign-in, from the lowest to the highest.
ACR_PASSWORD = "urn:idenplane:acr:password"
ACR_MFA = "urn:idenplane:acr:mfa"
ACR_WEBAUTHN = "urn:idenplane:acr:webauthn"
_ACR_ORDER = (ACR_PASSWORD, ACR_MFA, ACR_WEBAUTHN)

#: ``roles`` puts the user's roles in the access token.
DEFAULT_SCOPES = ("openid", "profile", "email", "roles")

_ID_TOKEN_TYPE = "ID"
_LOGOUT_TOKEN_TYPE = "logout+jwt"
_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout"


def satisfies_acr(acr: str | None, required: str) -> bool:
    """Whether a sign-in at ``acr`` is at least as strong as ``required``.

    A value that is not one of Idenplane's levels satisfies only itself.
    """
    if acr in _ACR_ORDER and required in _ACR_ORDER:
        return _ACR_ORDER.index(acr) >= _ACR_ORDER.index(required)
    return acr == required


class SignInError(IdenplaneError):
    """A sign-in did not complete.

    ``error`` is a short code: the one the server answered
    (``access_denied``, ...) or one of this module's. The message is meant for
    the log. It can name server details, so do not show it to the user.
    """

    def __init__(self, error: str, message: str) -> None:
        super().__init__(message)
        self.error = error


@dataclass(frozen=True)
class SignInRequest:
    """A sign-in in progress. Keep it in the browser's session, by
    :attr:`state`, and use it once."""

    url: str
    state: str
    nonce: str = field(repr=False)
    code_verifier: str = field(repr=False)
    redirect_uri: str
    max_age: int | None = None
    acr: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """The fields as JSON-serialisable values: ``SignInRequest(**data)``."""
        return asdict(self)


@dataclass(frozen=True)
class SignInResult:
    """A completed sign-in.

    ``claims`` are the ID token's, ``roles`` the verified access token's (read
    ``realm_roles`` and ``client_roles()``), and ``id_token`` is the hint
    :meth:`OIDCClient.logout_url` takes.
    """

    claims: Mapping[str, Any]
    roles: AccessTokenClaims
    id_token: str = field(repr=False)

    @property
    def issuer(self) -> str:
        """``iss``. Together with :attr:`subject` it identifies the user."""
        return str(self.claims["iss"])

    @property
    def subject(self) -> str:
        """``sub``: the user's ID, which never changes."""
        return str(self.claims["sub"])

    @property
    def session_id(self) -> str | None:
        """``sid``: the session a logout token can name."""
        return _text(self.claims.get("sid"))

    @property
    def acr(self) -> str | None:
        """The assurance level of the sign-in."""
        return _text(self.claims.get("acr"))

    @property
    def auth_time(self) -> int | None:
        """When the user last signed in (seconds since the epoch)."""
        return _seconds(self.claims.get("auth_time"))

    @property
    def issued_at(self) -> int:
        """When the ID token was issued (seconds since the epoch)."""
        return int(self.claims["iat"])


@dataclass(frozen=True)
class LogoutToken:
    """A verified back-channel logout token.

    With a ``session_id`` it ends that session only. Without one it ends every
    session the user started before ``issued_at``.
    """

    issuer: str
    subject: str | None
    session_id: str | None
    issued_at: int


class OIDCClient:
    """Signs users in to a web application. Thread-safe; create one.

    Args:
        issuer: The realm's issuer, e.g.
            ``https://auth.example.com/realms/my-realm``.
        client_id / client_secret: The client. Leave the secret out for a
            public client.
        scopes: The scopes requested; ``openid`` is required.
        leeway: Clock skew in seconds allowed for the tokens' times and
            ``max_age``.
        timeout_seconds: HTTP timeout of each request to the server.
        allow_insecure_http: Permit an ``http://`` issuer on a non-loopback
            host.
        session: A ``requests.Session`` to use (default: a new one).
    """

    def __init__(
        self,
        issuer: str,
        client_id: str,
        client_secret: str | None = None,
        *,
        scopes: Sequence[str] = DEFAULT_SCOPES,
        leeway: float = DEFAULT_LEEWAY_SECONDS,
        timeout_seconds: float = 10.0,
        allow_insecure_http: bool = False,
        session: requests.Session | None = None,
    ) -> None:
        if not client_id:
            raise ValueError("client_id is required")
        if isinstance(scopes, str) or "openid" not in scopes:
            raise ValueError('scopes must be a list that contains "openid"')
        self._session = session if session is not None else requests.Session()
        self._tokens = TokenVerifier(
            issuer,
            audience=client_id,
            leeway=leeway,
            timeout_seconds=timeout_seconds,
            allow_insecure_http=allow_insecure_http,
            session=self._session,
        )
        self._client_id = client_id
        self._credential = client_secret or ""
        self._scopes = tuple(scopes)
        self._leeway = leeway
        self._timeout = timeout_seconds

    @property
    def issuer(self) -> str:
        """The realm's issuer."""
        return self._tokens.issuer

    @property
    def leeway(self) -> float:
        """The clock skew allowed, in seconds."""
        return self._leeway

    # ── Sign-in ────────────────────────────────────────────────────

    def begin(
        self, redirect_uri: str, *, max_age: int | None = None, acr: str | None = None
    ) -> SignInRequest:
        """Start a sign-in: send the browser to the returned ``url``.

        ``max_age`` asks for a sign-in at most that many seconds old and
        ``acr`` for that assurance level or a higher one. :meth:`complete`
        refuses a sign-in that does not meet them.
        """
        state, nonce, verifier = (secrets.token_urlsafe(32) for _ in range(3))
        challenge = hashlib.sha256(verifier.encode("ascii")).digest()
        params = {
            "response_type": "code",
            "client_id": self._client_id,
            "redirect_uri": redirect_uri,
            "scope": " ".join(self._scopes),
            "state": state,
            "nonce": nonce,
            "code_challenge": base64.urlsafe_b64encode(challenge).rstrip(b"=").decode("ascii"),
            "code_challenge_method": "S256",
        }
        if max_age is not None:
            params["max_age"] = str(max_age)
        if acr is not None:
            # A preference every server reads, and the essential claim that
            # ENFORCE_ACR_ON_FRESH_LOGIN makes mandatory.
            params["acr_values"] = acr
            essential = {"id_token": {"acr": {"essential": True, "values": [acr]}}}
            params["claims"] = json.dumps(essential, separators=(",", ":"))
        return SignInRequest(
            url=_with_query(self._tokens._endpoint("authorization_endpoint"), params),
            state=state,
            nonce=nonce,
            code_verifier=verifier,
            redirect_uri=redirect_uri,
            max_age=max_age,
            acr=acr,
        )

    def complete(self, request: SignInRequest, params: Mapping[str, str]) -> SignInResult:
        """Finish a sign-in with the query parameters of the callback.

        Raises:
            SignInError: The sign-in was refused, or what came back is not the
                answer to ``request``.
            IdenplaneError: The server could not be reached.
        """
        if not hmac.compare_digest(params.get("state", "").encode(), request.state.encode()):
            raise SignInError("invalid_state", "the callback's state is not the request's")
        if params.get("iss", self.issuer) != self.issuer:
            raise SignInError("invalid_issuer", "the callback names another issuer (RFC 9207)")
        if "error" in params:
            raise SignInError(params["error"], params.get("error_description", params["error"]))
        code = params.get("code")
        if not code:
            raise SignInError("invalid_request", "the callback has no code")

        tokens = self._exchange(code, request)
        try:
            claims = self._id_token_claims(tokens["id_token"], request.nonce)
            roles = self._access_token_claims(tokens["access_token"], str(claims["sub"]))
        except TokenVerificationError as exc:
            raise SignInError("invalid_token", str(exc)) from exc
        result = SignInResult(claims=claims, roles=roles, id_token=tokens["id_token"])
        if request.max_age is not None and not self.is_recent(result.auth_time, request.max_age):
            raise SignInError("sign_in_too_old", "the sign-in is older than max_age")
        if request.acr is not None and not satisfies_acr(result.acr, request.acr):
            raise SignInError(
                "unmet_authentication_requirements",
                f"the sign-in is at {result.acr}, below {request.acr}",
            )
        return result

    def is_recent(self, auth_time: float | None, max_age: int) -> bool:
        """Whether a sign-in at ``auth_time`` is at most ``max_age`` seconds old."""
        return auth_time is not None and time.time() - auth_time <= max_age + self._leeway

    def _exchange(self, code: str, request: SignInRequest) -> dict[str, str]:
        data = {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": request.redirect_uri,
            "code_verifier": request.code_verifier,
        }
        auth = None
        if self._credential:
            # RFC 6749 §2.3.1: client_secret_basic form-encodes both parts.
            auth = (quote(self._client_id, safe=""), quote(self._credential, safe=""))
        else:
            data["client_id"] = self._client_id
        try:
            resp = self._session.post(
                self._tokens._endpoint("token_endpoint"),
                data=data,
                auth=auth,
                headers=self._tokens._headers,
                timeout=self._timeout,
                allow_redirects=False,
            )
        except requests.RequestException as exc:
            raise IdenplaneError(f"token request failed: {exc}") from exc
        try:
            body = resp.json()
        except ValueError:
            body = None
        body = body if isinstance(body, dict) else {}
        if resp.status_code == 400 and body.get("error") == "invalid_grant":
            raise SignInError("invalid_grant", "the code is not valid: expired, or already used")
        if resp.status_code != 200:
            raise IdenplaneError(
                f"token endpoint returned status {resp.status_code} ({body.get('error')})",
                status_code=resp.status_code,
            )
        tokens = {name: body.get(name) for name in ("id_token", "access_token")}
        if not all(isinstance(value, str) and value for value in tokens.values()):
            raise IdenplaneError("token response has no ID token or no access token")
        return {name: str(value) for name, value in tokens.items()}

    def _id_token_claims(self, token: str, nonce: str) -> dict[str, Any]:
        """OpenID Connect Core §3.1.3.7."""
        claims = self._tokens._decode(
            token, require=["exp", "iat", "iss", "sub", "aud"], what="ID token"
        )
        self._tokens._check_issuer_and_audience(claims)
        if claims.get("typ") != _ID_TOKEN_TYPE:
            raise TokenVerificationError(f"not an ID token (typ {claims.get('typ')!r})")
        azp = claims.get("azp")
        if azp != self._client_id and (azp is not None or len(_audience_list(claims["aud"])) > 1):
            raise TokenVerificationError("ID token was issued to another client (azp)")
        got = claims.get("nonce")
        if not isinstance(got, str) or not hmac.compare_digest(got.encode(), nonce.encode()):
            raise TokenVerificationError("ID token nonce is not the request's")
        return claims

    def _access_token_claims(self, token: str, subject: str) -> AccessTokenClaims:
        """The access token's claims, read for the roles. It came straight from
        the token endpoint for this client, so its audience (an API's, when
        there is one) and sender constraint do not matter here."""
        claims = self._tokens._decode(token, require=["exp", "iss", "sub"])
        if claims["iss"] != self.issuer or claims.get("typ") != ACCESS_TOKEN_TYPE:
            raise TokenVerificationError("not an access token of the realm")
        if claims["sub"] != subject:
            raise TokenVerificationError("the access token is another user's")
        return AccessTokenClaims(raw=claims)

    # ── Sign-out ───────────────────────────────────────────────────

    def logout_url(self, post_logout_redirect_uri: str, *, id_token: str | None = None) -> str:
        """Where to send the browser to sign out of Idenplane too.

        ``post_logout_redirect_uri`` must be registered on the client. Only
        with ``id_token`` does the server end the application's own session
        and revoke its tokens, besides the browser's.
        """
        params = {
            "client_id": self._client_id,
            "post_logout_redirect_uri": post_logout_redirect_uri,
        }
        if id_token:
            params["id_token_hint"] = id_token
        return _with_query(self._tokens._endpoint("end_session_endpoint"), params)

    def verify_logout_token(self, token: str) -> LogoutToken:
        """Check a back-channel logout token (Back-Channel Logout 1.0 §2.6).

        Raises:
            TokenVerificationError: The token is not accepted.
            IdenplaneError: The realm's keys could not be fetched.
        """
        claims = self._tokens._decode(
            token,
            require=["exp", "iat", "iss", "aud", "jti"],
            header_type=_LOGOUT_TOKEN_TYPE,
            what="logout token",
        )
        self._tokens._check_issuer_and_audience(claims)
        events = claims.get("events")
        if not isinstance(events, dict) or not isinstance(events.get(_LOGOUT_EVENT), dict):
            raise TokenVerificationError("not a logout token (events)")
        if "nonce" in claims:
            raise TokenVerificationError("a logout token must not have a nonce")
        subject, session_id = _text(claims.get("sub")), _text(claims.get("sid"))
        if subject is None and session_id is None:
            raise TokenVerificationError("logout token names neither a user nor a session")
        return LogoutToken(
            issuer=self.issuer,
            subject=subject,
            session_id=session_id,
            issued_at=int(claims["iat"]),
        )


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _seconds(value: Any) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _with_query(url: str, params: Mapping[str, str]) -> str:
    return f"{url}{'&' if urlsplit(url).query else '?'}{urlencode(params)}"
