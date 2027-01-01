"""Access-token verification for APIs (resource servers).

:class:`TokenVerifier` checks the access tokens an Idenplane realm issues, so a
Python API can protect its routes with them. A token is accepted when it is a
JWS signed with a key of the realm's JWKS, with an allowed asymmetric
algorithm, issued by the realm (``iss``), meant for this API (``aud``), not
expired (``exp``, required) or not yet valid (``nbf``), and marked as an
access token (``"typ": "Bearer"``). A certificate-bound token (RFC 8705) also
needs the client certificate it is bound to.

Quick start::

    from idenplane.verify import TokenVerifier

    verifier = TokenVerifier(
        "https://auth.example.com/realms/my-realm",
        audience="my-spa",  # client ID(s) whose access tokens this API accepts
    )
    claims = verifier.verify(token)
    if claims.has_scope("orders:read"): ...

Framework integrations: :mod:`idenplane.integrations.fastapi` and
:mod:`idenplane.integrations.flask`.

Signatures are checked with PyJWT (``PyJWT[crypto]``). The JWKS is fetched
with ``requests`` and cached here rather than with ``PyJWKClient``, so that a
token naming an unknown key ID refetches the keys at most once per
``jwks_refresh_interval`` (``PyJWKClient`` refetches for every such token) and
symmetric (``oct``) keys are never used.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import math
import ssl
import threading
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote, urlparse

import jwt
import requests

from idenplane._version import __version__
from idenplane.dpop import (
    DEFAULT_DPOP_MAX_AGE,
    DPOP_ALGS,
    DPoPReplayCache,
    MemoryDPoPReplayCache,
    _InvalidDPoPProof,
    _bound_thumbprint,
    _matches,
    _verify_proof,
)
from idenplane.exceptions import IdenplaneError

__all__ = [
    "ACCESS_TOKEN_TYPE",
    "DEFAULT_ALGORITHMS",
    "AccessTokenClaims",
    "AuthorizationError",
    "TokenExpiredError",
    "TokenVerificationError",
    "TokenVerifier",
    "check_requirements",
    "issuer_url",
    "pem_to_der",
]

#: The ``typ`` claim of every access token Idenplane issues. The realm signs
#: ID tokens (``"typ": "ID"``), logout tokens and admin tokens with the same
#: key, so a valid signature alone does not make a JWT an access token
#: (RFC 8725 §3.11).
ACCESS_TOKEN_TYPE = "Bearer"

#: The JWS algorithms accepted unless ``algorithms`` narrows them. Idenplane
#: signs with RS256 by default, and with ES256 or EdDSA (Ed25519) where a realm
#: or client chooses them. ``none`` and the HMAC family (HS256, ...) are never
#: accepted, whatever the token header says.
DEFAULT_ALGORITHMS: tuple[str, ...] = (
    "RS256",
    "RS384",
    "RS512",
    "PS256",
    "PS384",
    "PS512",
    "ES256",
    "ES384",
    "ES512",
    "EdDSA",
)

DEFAULT_LEEWAY_SECONDS = 30.0
DEFAULT_JWKS_CACHE_TTL_SECONDS = 600.0
DEFAULT_JWKS_REFRESH_INTERVAL_SECONDS = 30.0
_DEFAULT_TIMEOUT_SECONDS = 30.0
_EC_CURVES = {"ES256": "P-256", "ES384": "P-384", "ES512": "P-521"}


def issuer_url(base_url: str, realm: str) -> str:
    """Return the issuer of a realm: ``{base_url}/realms/{realm}``."""
    return f"{base_url.rstrip('/')}/realms/{quote(realm, safe='')}"


class TokenVerificationError(IdenplaneError):
    """The token is not accepted (answer ``401`` with ``invalid_token``)."""

    error = "invalid_token"


class TokenExpiredError(TokenVerificationError):
    """The token has expired."""


class _DPoPError(TokenVerificationError):
    def __init__(self, description: str, error: str = "invalid_token") -> None:
        super().__init__(description)
        self.error = error


class AuthorizationError(IdenplaneError):
    """A request is refused; raised by :meth:`TokenVerifier.authorize`.

    ``status_code`` is the HTTP status to answer with (400, 401, 403 or 503),
    :attr:`www_authenticate` the ``WWW-Authenticate`` header (RFC 6750 §3)
    or ``None``, and :meth:`to_dict` a JSON body.
    """

    def __init__(
        self,
        status_code: int,
        error: str,
        description: str,
        *,
        scope: str | None = None,
        challenge: bool = True,
        dpop: bool = False,
    ) -> None:
        super().__init__(description, status_code=status_code)
        self.error = error
        self.description = description
        self.scope = scope
        self._challenge = challenge
        self._dpop = dpop

    @property
    def www_authenticate(self) -> str | None:
        """The ``WWW-Authenticate`` header value, or ``None``."""
        if not self._challenge:
            return None
        if self.error == "unauthorized":
            # RFC 6750 §3.1: no error code when no credentials were sent.
            return f"Bearer, DPoP {DPOP_ALGS}" if self._dpop else "Bearer"
        params = [f'error="{self.error}"', f'error_description="{self.description}"']
        if self.scope:
            params.append(f'scope="{self.scope}"')
        if self._dpop:
            params.append(DPOP_ALGS)
        return ("DPoP " if self._dpop else "Bearer ") + ", ".join(params)

    @property
    def headers(self) -> dict[str, str]:
        """Response headers: ``WWW-Authenticate`` when there is one."""
        value = self.www_authenticate
        return {"WWW-Authenticate": value} if value else {}

    def to_dict(self) -> dict[str, str]:
        """A JSON body: ``{"error": ..., "error_description": ...}``."""
        return {"error": self.error, "error_description": self.description}


@dataclass(frozen=True)
class AccessTokenClaims:
    """The claims of a verified access token.

    Every claim is in :attr:`raw`; the properties read the common ones.
    """

    raw: Mapping[str, Any] = field(default_factory=dict)

    def __getitem__(self, name: str) -> Any:
        return self.raw[name]

    def get(self, name: str, default: Any = None) -> Any:
        """Return a claim, or ``default`` when the token does not have it."""
        return self.raw.get(name, default)

    @property
    def issuer(self) -> str | None:
        """``iss``."""
        return _str_or_none(self.raw.get("iss"))

    @property
    def subject(self) -> str | None:
        """``sub``: the user's ID, or the client's for client credentials."""
        return _str_or_none(self.raw.get("sub"))

    @property
    def audience(self) -> list[str]:
        """``aud``, always as a list."""
        return _audience_list(self.raw.get("aud"))

    @property
    def expires_at(self) -> int | None:
        """``exp`` (seconds since the epoch)."""
        exp = self.raw.get("exp")
        return int(exp) if isinstance(exp, (int, float)) else None

    @property
    def authorized_party(self) -> str | None:
        """``azp`` (or ``client_id``): the client the token was issued to."""
        return _str_or_none(self.raw.get("azp")) or _str_or_none(self.raw.get("client_id"))

    @property
    def preferred_username(self) -> str | None:
        """``preferred_username``."""
        return _str_or_none(self.raw.get("preferred_username"))

    @property
    def email(self) -> str | None:
        """``email``."""
        return _str_or_none(self.raw.get("email"))

    @property
    def scopes(self) -> list[str]:
        """The granted scopes (``scope``, split on spaces)."""
        scope = self.raw.get("scope")
        return scope.split() if isinstance(scope, str) else []

    def has_scope(self, scope: str) -> bool:
        """Whether the token was granted ``scope``."""
        return scope in self.scopes

    def has_all_scopes(self, scopes: Sequence[str]) -> bool:
        """Whether the token was granted every one of ``scopes``."""
        granted = set(self.scopes)
        return all(s in granted for s in scopes)

    @property
    def realm_roles(self) -> list[str]:
        """The user's realm roles (``realm_access.roles``)."""
        return _roles(self.raw.get("realm_access"))

    def has_realm_role(self, role: str) -> bool:
        """Whether the user holds the realm role."""
        return role in self.realm_roles

    def client_roles(self, client_id: str) -> list[str]:
        """The user's roles of a client (``resource_access.<client_id>.roles``)."""
        access = self.raw.get("resource_access")
        return _roles(access.get(client_id)) if isinstance(access, dict) else []

    def has_client_role(self, client_id: str, role: str) -> bool:
        """Whether the user holds the role of the client."""
        return role in self.client_roles(client_id)


def _str_or_none(value: Any) -> str | None:
    return value if isinstance(value, str) else None


def _audience_list(aud: Any) -> list[str]:
    if isinstance(aud, str):
        return [aud]
    if isinstance(aud, list):
        return [a for a in aud if isinstance(a, str)]
    return []


def _roles(access: Any) -> list[str]:
    if not isinstance(access, dict):
        return []
    roles = access.get("roles")
    return [r for r in roles if isinstance(r, str)] if isinstance(roles, list) else []


def _is_loopback_host(host: str | None) -> bool:
    if host is None:
        return False
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _check_url(url: str, what: str, allow_insecure_http: bool) -> None:
    parsed = urlparse(url)
    if parsed.scheme == "https":
        return
    if parsed.scheme == "http" and (allow_insecure_http or _is_loopback_host(parsed.hostname)):
        return
    raise ValueError(
        f'{what} must use "https://" (got {url!r}); set allow_insecure_http=True '
        "if plaintext HTTP is intentional"
    )


def _same_media_type(a: str, b: str) -> bool:
    """Compare ``typ`` values as RFC 7515 §4.1.9 says."""

    def norm(s: str) -> str:
        s = s.lower()
        return s[len("application/") :] if s.startswith("application/") else s

    return norm(a) == norm(b)


def _key_fits(jwk: Mapping[str, Any], alg: str) -> bool:
    if jwk.get("alg") not in (None, alg):
        return False
    kty = jwk.get("kty")
    if kty == "RSA":
        return alg.startswith(("RS", "PS"))
    if kty == "EC":
        return _EC_CURVES.get(alg) == jwk.get("crv")
    if kty == "OKP":
        return alg == "EdDSA" and jwk.get("crv") == "Ed25519"
    return False


@dataclass(frozen=True)
class _Key:
    jwk: Mapping[str, Any]
    key: Any


class TokenVerifier:
    """Validates Idenplane access tokens. Thread-safe; create one per issuer.

    Args:
        issuer: The realm's issuer, e.g.
            ``https://auth.example.com/realms/my-realm`` (see
            :func:`issuer_url`). Tokens must name it in ``iss``, and the
            discovery document must too.
        audience: The audience, or audiences, this API accepts: the client
            IDs (or resource identifiers) whose access tokens it honours. A
            token is accepted when its ``aud`` contains one of them. Required
            unless ``verify_audience=False``: without the check, any access
            token the realm issued to any client would be accepted.
        verify_audience: ``False`` accepts tokens whatever their ``aud``.
        algorithms: The JWS algorithms accepted (default
            :data:`DEFAULT_ALGORITHMS`). Asymmetric algorithms only.
        leeway: Clock skew in seconds allowed for ``exp``, ``nbf`` and ``iat``.
        jwks_cache_ttl: Seconds the realm's keys are used before they are
            fetched again.
        jwks_refresh_interval: The shortest time in seconds between two JWKS
            fetches caused by tokens naming an unknown key.
        header_type: Require the JOSE header ``typ`` to be this value (for
            example ``at+jwt``). Idenplane sets ``JWT`` there and marks access
            tokens with the ``typ`` claim, which is always checked.
        introspection_client_id / introspection_client_secret: Enable token
            introspection (RFC 7662) as this confidential client. A token that
            is not a JWT is then introspected instead of being refused.
        introspect_always: Also introspect JWTs that verify locally, so a
            revoked token is refused before it expires (one request per call).
        timeout_seconds: HTTP timeout for discovery, the JWKS and
            introspection.
        allow_insecure_http: Permit an ``http://`` issuer on a non-loopback
            host.
        session: A ``requests.Session`` to use (default: a new one).
        dpop: Accept DPoP presentations in :meth:`authorize` (default: False).
        dpop_max_age: Maximum DPoP proof age and future clock skew in seconds.
        dpop_replay_cache: An atomic DPoP replay cache (default: in-memory).

    The discovery document and the keys are fetched on first use; call
    :meth:`load` at start-up to fail fast instead.
    """

    def __init__(
        self,
        issuer: str,
        *,
        audience: str | Sequence[str] | None = None,
        verify_audience: bool = True,
        algorithms: Sequence[str] = DEFAULT_ALGORITHMS,
        leeway: float = DEFAULT_LEEWAY_SECONDS,
        jwks_cache_ttl: float = DEFAULT_JWKS_CACHE_TTL_SECONDS,
        jwks_refresh_interval: float = DEFAULT_JWKS_REFRESH_INTERVAL_SECONDS,
        header_type: str | None = None,
        introspection_client_id: str | None = None,
        introspection_client_secret: str | None = None,
        introspect_always: bool = False,
        timeout_seconds: float = _DEFAULT_TIMEOUT_SECONDS,
        allow_insecure_http: bool = False,
        session: requests.Session | None = None,
        dpop: bool = False,
        dpop_max_age: float = DEFAULT_DPOP_MAX_AGE,
        dpop_replay_cache: DPoPReplayCache | None = None,
    ) -> None:
        self._issuer = issuer.rstrip("/")
        if not self._issuer:
            raise ValueError("issuer is required")
        self._allow_insecure_http = allow_insecure_http
        _check_url(self._issuer, "issuer", allow_insecure_http)

        audiences = [audience] if isinstance(audience, str) else list(audience or [])
        if verify_audience and (not audiences or not all(audiences)):
            raise ValueError(
                "audience is required: the client ID (or IDs) whose access tokens this "
                "API accepts, or verify_audience=False"
            )
        self._audiences = audiences
        self._verify_audience = verify_audience

        algs = list(algorithms)
        bad = [a for a in algs if a not in DEFAULT_ALGORITHMS]
        if not algs or bad:
            raise ValueError(
                f"algorithms not allowed: {bad or algs}; use asymmetric algorithms only "
                f"({', '.join(DEFAULT_ALGORITHMS)})"
            )
        self._algorithms = algs
        if leeway < 0:
            raise ValueError("leeway must not be negative")
        self._leeway = leeway
        self._jwks_cache_ttl = jwks_cache_ttl
        self._jwks_refresh_interval = jwks_refresh_interval
        self._header_type = header_type
        if introspect_always and not introspection_client_id:
            raise ValueError("introspect_always requires introspection_client_id")
        self._introspection_client_id = introspection_client_id
        self._introspection_credential = introspection_client_secret or ""
        self._introspect_always = introspect_always
        if not math.isfinite(dpop_max_age) or dpop_max_age <= 0:
            raise ValueError("dpop_max_age must be positive and finite")
        self._dpop_cache = dpop_replay_cache if dpop else None
        if dpop and self._dpop_cache is None:
            self._dpop_cache = MemoryDPoPReplayCache()
        self._dpop_max_age = dpop_max_age
        self._timeout = timeout_seconds
        self._session = session if session is not None else requests.Session()
        self._headers = {
            "Accept": "application/json",
            "User-Agent": f"idenplane-python/{__version__}",
        }

        self._lock = threading.Lock()  # guards the fields below
        self._fetch_lock = threading.Lock()  # serialises network fetches
        self._metadata: dict[str, Any] = {}
        self._jwks_uri: str | None = None
        self._introspection_endpoint: str | None = None
        self._keys: list[_Key] = []
        self._fetched_at: float | None = None
        self._last_attempt: float | None = None
        self._clock = time.monotonic

    @property
    def issuer(self) -> str:
        """The issuer tokens must name in ``iss``."""
        return self._issuer

    @property
    def dpop_enabled(self) -> bool:
        """Whether this verifier accepts DPoP requests."""
        return self._dpop_cache is not None

    # ── Discovery and keys ─────────────────────────────────────────

    def load(self) -> None:
        """Fetch the discovery document and the keys now.

        Raises:
            IdenplaneError: When either cannot be fetched or the discovery
                document names another issuer.
        """
        with self._fetch_lock:
            self._discover()
            self._fetch_keys()

    def _get_json(self, url: str) -> Any:
        try:
            resp = self._session.get(url, headers=self._headers, timeout=self._timeout)
        except requests.RequestException as exc:
            raise IdenplaneError(f"GET {url} failed: {exc}") from exc
        if not 200 <= resp.status_code < 300:
            raise IdenplaneError(
                f"GET {url}: server returned status {resp.status_code}",
                status_code=resp.status_code,
            )
        try:
            return resp.json()
        except ValueError as exc:
            raise IdenplaneError(f"GET {url}: invalid JSON") from exc

    def _discover(self) -> None:
        if self._jwks_uri is not None:
            return
        doc = self._get_json(f"{self._issuer}/.well-known/openid-configuration")
        if not isinstance(doc, dict):
            raise IdenplaneError("discovery document is not a JSON object")
        if doc.get("issuer") != self._issuer:
            raise IdenplaneError(
                f"discovery document names issuer {doc.get('issuer')!r}, expected {self._issuer!r}"
            )
        jwks_uri = doc.get("jwks_uri")
        if not isinstance(jwks_uri, str) or not jwks_uri:
            raise IdenplaneError("discovery document has no jwks_uri")
        _check_url(jwks_uri, "jwks_uri", self._allow_insecure_http)
        endpoint = doc.get("introspection_endpoint")
        if self._introspection_client_id:
            if not isinstance(endpoint, str) or not endpoint:
                raise IdenplaneError(
                    "introspection is enabled but the discovery document has no "
                    "introspection_endpoint"
                )
            _check_url(endpoint, "introspection_endpoint", self._allow_insecure_http)
            self._introspection_endpoint = endpoint
        self._metadata = doc
        self._jwks_uri = jwks_uri

    def _endpoint(self, name: str) -> str:
        """An endpoint of the discovery document, fetched when needed."""
        if self._jwks_uri is None:
            with self._fetch_lock:
                self._discover()
        url = self._metadata.get(name)
        if not isinstance(url, str) or not url:
            raise IdenplaneError(f"discovery document has no {name}")
        _check_url(url, name, self._allow_insecure_http)
        return url

    def _fetch_keys(self) -> None:
        """Fetch the JWKS (call with ``_fetch_lock`` held)."""
        with self._lock:
            self._last_attempt = self._clock()
        assert self._jwks_uri is not None
        data = self._get_json(self._jwks_uri)
        raw_keys = data.get("keys") if isinstance(data, dict) else None
        if not isinstance(raw_keys, list):
            raise IdenplaneError("JWKS has no keys array")
        keys: list[_Key] = []
        for jwk in raw_keys:
            # Public signature keys of a supported type only: never an
            # "oct" (HMAC) key, nor a private key.
            if not isinstance(jwk, dict) or jwk.get("kty") not in ("RSA", "EC", "OKP"):
                continue
            if "d" in jwk or jwk.get("use") not in (None, "sig"):
                continue
            try:
                key = jwt.PyJWK(jwk).key
            except Exception:  # an unsupported key: not one this verifier can use
                continue
            keys.append(_Key(jwk=jwk, key=key))
        with self._lock:
            self._keys = keys
            self._fetched_at = self._clock()

    def _refresh(self) -> bool:
        """Fetch the keys unless that was tried within the refresh interval."""
        with self._fetch_lock:
            with self._lock:
                last = self._last_attempt
            if last is not None and self._clock() - last < self._jwks_refresh_interval:
                return False
            with self._lock:
                self._last_attempt = self._clock()
            self._discover()
            self._fetch_keys()
            return True

    def _find_key(self, kid: str | None, alg: str) -> _Key | None:
        with self._lock:
            keys = list(self._keys)
        if kid is not None:
            match = next((k for k in keys if k.jwk.get("kid") == kid), None)
        else:
            fitting = [k for k in keys if _key_fits(k.jwk, alg)]
            if len(fitting) > 1:
                raise TokenVerificationError("token has no kid and the realm has several keys")
            match = fitting[0] if fitting else None
        if match is not None and not _key_fits(match.jwk, alg):
            raise TokenVerificationError("the signing key does not fit the token's algorithm")
        return match

    def _key(self, kid: str | None, alg: str) -> _Key:
        with self._lock:
            fetched_at = self._fetched_at
        stale_error: IdenplaneError | None = None
        if fetched_at is None or self._clock() - fetched_at >= self._jwks_cache_ttl:
            try:
                self._refresh()
            except IdenplaneError as exc:
                stale_error = exc  # the keys already cached are still used
        key = self._find_key(kid, alg)
        if key is not None:
            return key
        if stale_error is not None:
            raise stale_error
        with self._lock:
            never_fetched = self._fetched_at is None
        if never_fetched:
            # Still no keys, and the last attempt was too recent to retry.
            raise IdenplaneError("the realm's signing keys could not be fetched")
        # An unknown key: the realm may have rotated its keys.
        if self._refresh():
            key = self._find_key(kid, alg)
            if key is not None:
                return key
        raise TokenVerificationError("no signing key of the realm matches the token")

    # ── Verification ───────────────────────────────────────────────

    def verify(
        self,
        token: str,
        *,
        certificate: bytes | None = None,
        certificate_thumbprint: str | None = None,
    ) -> AccessTokenClaims:
        """Validate an access token and return its claims.

        Args:
            token: The token from ``Authorization: Bearer <token>``.
            certificate: The DER client certificate of a mutual-TLS request;
                a certificate-bound token (``cnf.x5t#S256``) is refused
                without the certificate it is bound to.
            certificate_thumbprint: Instead of ``certificate``, its SHA-256
                thumbprint (base64url), e.g. from a TLS-terminating proxy you
                trust.

        Use :meth:`authorize` to verify a DPoP-bound token with its request proof.

        Raises:
            TokenExpiredError: The token has expired.
            TokenVerificationError: The token is not accepted.
            IdenplaneError: The realm's keys or introspection endpoint could
                not be reached.
        """
        claims = self._verify(token, _thumbprint(certificate, certificate_thumbprint))
        self._check_dpop(claims.raw, token)
        return claims

    def _verify(self, token: str, thumbprint: str | None) -> AccessTokenClaims:
        if not token:
            raise TokenVerificationError("token is empty")
        if token.count(".") != 2:
            # Not a JWS in compact form: an opaque token, if anything.
            if not self._introspection_client_id:
                raise TokenVerificationError("token is not a JWT")
            return self._introspect(token, thumbprint)

        payload = self._decode(token, require=["exp", "iss", "sub"], header_type=self._header_type)
        self._check_issuer_and_audience(payload)
        if payload.get("typ") != ACCESS_TOKEN_TYPE:
            raise TokenVerificationError(f"not an access token (typ {payload.get('typ')!r})")
        _check_binding(payload, thumbprint)
        if self._introspect_always:
            introspected = self._introspect(token, thumbprint)
            if _bound_thumbprint(introspected.raw) != _bound_thumbprint(payload):
                raise _DPoPError("The access token has inconsistent DPoP bindings")
        return AccessTokenClaims(raw=payload)

    def _decode(
        self,
        token: str,
        *,
        require: list[str],
        header_type: str | None = None,
        what: str = "access token",
    ) -> dict[str, Any]:
        """The claims of a JWT the realm signed that is valid now. The caller
        checks what kind of token it is, its issuer and its audience."""
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise TokenVerificationError("token is malformed") from exc
        alg = header.get("alg")
        if not isinstance(alg, str) or alg not in self._algorithms:
            # "none", HS256, ... are refused here, before any key is looked up.
            raise TokenVerificationError("token uses an algorithm that is not allowed")
        if "crit" in header:
            raise TokenVerificationError("token has critical header parameters")
        if header_type is not None and not _same_media_type(
            str(header.get("typ", "")), header_type
        ):
            raise TokenVerificationError(f"token header typ is not {header_type}")
        kid = header.get("kid")
        if kid is not None and not isinstance(kid, str):
            raise TokenVerificationError("token kid is not a string")

        key = self._key(kid, alg)
        if self._jwks_uri is None:  # pragma: no cover - _key always discovers
            raise IdenplaneError("discovery did not complete")
        try:
            payload: dict[str, Any] = jwt.decode(
                token,
                key.key,
                algorithms=[alg],
                leeway=self._leeway,
                options={
                    "require": require,
                    "verify_aud": False,  # checked by the caller: any of the audiences
                    "verify_iss": False,  # checked by the caller: exact match
                },
            )
        except jwt.ExpiredSignatureError as exc:
            raise TokenExpiredError(f"{what} has expired") from exc
        except jwt.InvalidSignatureError as exc:
            raise TokenVerificationError("token signature is invalid") from exc
        except jwt.PyJWTError as exc:
            raise TokenVerificationError(f"token is invalid: {exc}") from exc
        return payload

    def _check_issuer_and_audience(self, payload: Mapping[str, Any]) -> None:
        iss = payload.get("iss")
        if iss is not None and iss != self._issuer:
            raise TokenVerificationError("token was issued by another issuer")
        if self._verify_audience and not set(_audience_list(payload.get("aud"))) & set(
            self._audiences
        ):
            raise TokenVerificationError("token is not meant for this audience")

    def introspect(
        self,
        token: str,
        *,
        certificate: bytes | None = None,
        certificate_thumbprint: str | None = None,
    ) -> AccessTokenClaims:
        """Ask the introspection endpoint (RFC 7662) about a token.

        Returns its claims when it is an active access token. Needs
        ``introspection_client_id``. The server answers ``active: true`` only
        to the client the token was issued to or a client in its ``aud``.
        """
        if not self._introspection_client_id:
            raise ValueError("introspection is not enabled: pass introspection_client_id")
        claims = self._introspect(token, _thumbprint(certificate, certificate_thumbprint))
        self._check_dpop(claims.raw, token)
        return claims

    def _introspect(self, token: str, thumbprint: str | None) -> AccessTokenClaims:
        if self._introspection_endpoint is None:
            with self._fetch_lock:
                self._discover()
        endpoint = self._introspection_endpoint
        assert endpoint is not None and self._introspection_client_id is not None
        try:
            resp = self._session.post(
                endpoint,
                data={"token": token, "token_type_hint": "access_token"},
                # RFC 6749 §2.3.1: client_secret_basic form-encodes both parts.
                auth=(
                    quote(self._introspection_client_id, safe=""),
                    quote(self._introspection_credential, safe=""),
                ),
                headers=self._headers,
                timeout=self._timeout,
            )
        except requests.RequestException as exc:
            raise IdenplaneError(f"introspection request failed: {exc}") from exc
        if resp.status_code != 200:
            raise IdenplaneError(
                f"introspection endpoint returned status {resp.status_code}",
                status_code=resp.status_code,
            )
        try:
            data = resp.json()
        except ValueError as exc:
            raise IdenplaneError("introspection response is not valid JSON") from exc
        if not isinstance(data, dict) or data.get("active") is not True:
            raise TokenVerificationError("token is not active")
        token_type = data.get("token_type")
        kind = str(token_type).lower()
        if kind == "dpop" and not _bound_thumbprint(data):
            raise _DPoPError("The access token is missing a valid DPoP binding")
        if token_type is not None and kind not in ("bearer", "access_token", "dpop"):
            # A refresh token introspects as active too.
            raise TokenVerificationError(f"not an access token (token_type {token_type!r})")
        if data.get("typ") not in (None, ACCESS_TOKEN_TYPE):
            raise TokenVerificationError(f"not an access token (typ {data.get('typ')!r})")
        self._check_issuer_and_audience(data)
        now = time.time()
        exp = data.get("exp")
        if isinstance(exp, (int, float)) and now - self._leeway >= exp:
            raise TokenExpiredError("access token has expired")
        nbf = data.get("nbf")
        if isinstance(nbf, (int, float)) and now + self._leeway < nbf:
            raise TokenVerificationError("token is not valid yet (nbf)")
        _check_binding(data, thumbprint)
        claims = {k: v for k, v in data.items() if k != "active"}
        return AccessTokenClaims(raw=claims)

    def _check_dpop(
        self,
        claims: Mapping[str, Any],
        token: str,
        *,
        use_dpop: bool = False,
        proof: str | Sequence[str] | None = None,
        method: str | None = None,
        url: str | None = None,
    ) -> None:
        binding = _bound_thumbprint(claims)
        if not use_dpop:
            if binding is not None:
                raise _DPoPError("The access token requires the DPoP authorization scheme")
            return
        if self._dpop_cache is None or not binding:
            raise _DPoPError("The access token is missing a valid DPoP binding")
        try:
            jkt, jti, expires_at = _verify_proof(proof, method, url, token, self._dpop_max_age)
        except _InvalidDPoPProof as exc:
            raise _DPoPError(str(exc), "invalid_dpop_proof") from exc
        if not _matches(binding, jkt):
            raise _DPoPError("The access token is bound to another DPoP key")
        try:
            claimed = self._dpop_cache.claim(jkt, jti, expires_at)
        except Exception as exc:
            raise IdenplaneError("The DPoP replay cache is unavailable") from exc
        if not claimed:
            raise _DPoPError("The DPoP proof has already been used", "invalid_dpop_proof")

    # ── Requests ───────────────────────────────────────────────────

    def authorize(
        self,
        authorization: str | Sequence[str] | None,
        *,
        scopes: Sequence[str] = (),
        realm_roles: Sequence[str] = (),
        client_roles: Mapping[str, Sequence[str]] | None = None,
        certificate: bytes | None = None,
        certificate_thumbprint: str | None = None,
        dpop_proof: str | Sequence[str] | None = None,
        method: str | None = None,
        url: str | None = None,
    ) -> AccessTokenClaims:
        """Check a request's ``Authorization`` header and what it may do.

        The building block of the framework integrations; use it for any
        other framework. ``authorization`` is the header value, or every
        value when the request has several. The token must have every one of
        ``scopes``, the user every one of ``realm_roles`` and, for each client
        in ``client_roles``, every one of its roles.

        For DPoP, pass all values of the DPoP header, the request method, and
        its absolute URL as seen by the client.

        Raises:
            AuthorizationError: With the status to answer, as RFC 6750 §3
                says: 401 without a token or with one that is not accepted,
                400 for a malformed header, 403 with ``insufficient_scope``
                for a missing scope, 403 for a missing role, and 503 when the
                realm's keys could not be fetched.
        """
        token, use_dpop = _authorization_token(authorization, self.dpop_enabled)
        try:
            if use_dpop:
                claims = self._verify(token, _thumbprint(certificate, certificate_thumbprint))
                self._check_dpop(
                    claims.raw, token, use_dpop=True, proof=dpop_proof, method=method, url=url
                )
            else:
                claims = self.verify(
                    token, certificate=certificate, certificate_thumbprint=certificate_thumbprint
                )
        except _DPoPError as exc:
            raise AuthorizationError(401, exc.error, str(exc), dpop=self.dpop_enabled) from exc
        except TokenExpiredError as exc:
            raise AuthorizationError(
                401, "invalid_token", "The access token expired", dpop=use_dpop
            ) from exc
        except TokenVerificationError as exc:
            raise AuthorizationError(
                401, "invalid_token", "The access token is invalid", dpop=use_dpop
            ) from exc
        except IdenplaneError as exc:
            raise AuthorizationError(
                503,
                "temporarily_unavailable",
                "The access token could not be checked",
                challenge=False,
            ) from exc
        check_requirements(
            claims, scopes=scopes, realm_roles=realm_roles, client_roles=client_roles
        )
        return claims


def check_requirements(
    claims: AccessTokenClaims,
    *,
    scopes: Sequence[str] = (),
    realm_roles: Sequence[str] = (),
    client_roles: Mapping[str, Sequence[str]] | None = None,
) -> None:
    """Raise :class:`AuthorizationError` (403) unless the token has every
    scope and the user every role asked for."""
    if not claims.has_all_scopes(scopes):
        raise AuthorizationError(
            403,
            "insufficient_scope",
            "The access token lacks a required scope",
            scope=" ".join(scopes),
            dpop=_bound_thumbprint(claims.raw) is not None,
        )
    missing_realm = [r for r in realm_roles if not claims.has_realm_role(r)]
    missing_client = [
        r
        for client_id, roles in (client_roles or {}).items()
        for r in roles
        if not claims.has_client_role(client_id, r)
    ]
    if missing_realm or missing_client:
        raise AuthorizationError(
            403, "forbidden", "The user lacks a required role", challenge=False
        )


def _authorization_token(
    authorization: str | Sequence[str] | None, dpop_enabled: bool
) -> tuple[str, bool]:
    values = [authorization] if isinstance(authorization, str) else list(authorization or [])
    if len(values) > 1:
        raise AuthorizationError(400, "invalid_request", "More than one Authorization header")
    scheme, _, token = (values[0] if values else "").partition(" ")
    use_dpop = dpop_enabled and scheme.lower() == "dpop"
    if not use_dpop and scheme.lower() != "bearer":
        raise AuthorizationError(
            401, "unauthorized", "An access token is required", dpop=dpop_enabled
        )
    token = token.lstrip(" ")
    if not _is_b64token(token):
        kind = "DPoP" if use_dpop else "bearer"
        raise AuthorizationError(400, "invalid_request", f"Malformed {kind} token", dpop=use_dpop)
    return token, use_dpop


def _is_b64token(s: str) -> bool:
    """RFC 6750 b64token: 1*( ALPHA / DIGIT / "-" / "." / "_" / "~" / "+" / "/" ) *"="."""
    body = s.rstrip("=")
    allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~+/")
    return bool(body) and all(c in allowed for c in body)


def _thumbprint(certificate: bytes | None, thumbprint: str | None) -> str | None:
    if certificate is not None:
        digest = hashlib.sha256(certificate).digest()
        return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return thumbprint


def pem_to_der(pem: str) -> bytes:
    """Convert a PEM certificate (as servers put in ``SSL_CLIENT_CERT``) to DER."""
    return ssl.PEM_cert_to_DER_cert(pem)


def _check_binding(claims: Mapping[str, Any], thumbprint: str | None) -> None:
    """RFC 8705 §3: a certificate-bound token needs its certificate."""
    cnf = claims.get("cnf")
    bound = cnf.get("x5t#S256") if isinstance(cnf, dict) else None
    if not bound:
        return
    if thumbprint is None:
        raise TokenVerificationError(
            "certificate-bound token presented without a client certificate"
        )
    if not hmac.compare_digest(str(bound), thumbprint):
        raise TokenVerificationError("token is bound to another client certificate")
