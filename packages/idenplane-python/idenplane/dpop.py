"""DPoP proof verification and replay protection (RFC 9449)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import threading
import time
from collections.abc import Mapping, Sequence
from typing import Any, Protocol
from urllib.parse import quote, urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

# The asymmetric proof algorithms supported by both SDKs and the server.
DPOP_ALGORITHMS = ("ES256", "ES384", "EdDSA", "RS256", "PS256")
DPOP_ALGS = 'algs="' + " ".join(DPOP_ALGORITHMS) + '"'
DEFAULT_DPOP_MAX_AGE = 60.0
_KEY_TYPES = {
    "ES256": ("EC", "P-256", ("crv", "kty", "x", "y")),
    "ES384": ("EC", "P-384", ("crv", "kty", "x", "y")),
    "EdDSA": ("OKP", "Ed25519", ("crv", "kty", "x")),
    "RS256": ("RSA", None, ("e", "kty", "n")),
    "PS256": ("RSA", None, ("e", "kty", "n")),
}
_PRIVATE_MEMBERS = {"d", "p", "q", "dp", "dq", "qi", "oth", "k"}
_UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
_ESCAPE = re.compile(r"%([0-9a-fA-F]{2})")
_COMPACT_JWS = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")


class DPoPReplayCache(Protocol):
    """A shared store for DPoP proof IDs.

    Atomically record (thumbprint, jti) until expires_at (Unix seconds) and
    return True only for a new claim. Raise an exception if the store is
    unavailable. Implementations must be safe to call from multiple threads.
    """

    def claim(self, thumbprint: str, jti: str, expires_at: float) -> bool: ...


class MemoryDPoPReplayCache:
    """An in-memory replay cache for a single process."""

    def __init__(self) -> None:
        self._entries: dict[tuple[str, str], float] = {}
        self._lock = threading.Lock()
        self._next_cleanup = 0.0

    def claim(self, thumbprint: str, jti: str, expires_at: float) -> bool:
        key = (thumbprint, jti)
        with self._lock:
            now = time.time()
            if now >= self._next_cleanup:
                self._entries = {k: until for k, until in self._entries.items() if until > now}
                self._next_cleanup = now + 1
            if expires_at <= now or self._entries.get(key, 0) > now:
                return False
            self._entries[key] = expires_at
            return True


class _InvalidDPoPProof(ValueError):
    pass


def _hash(value: bytes) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(value).digest()).rstrip(b"=").decode("ascii")


def _matches(value: Any, expected: str) -> bool:
    return isinstance(value, str) and value.isascii() and hmac.compare_digest(value, expected)


def _bound_thumbprint(claims: Mapping[str, Any]) -> str | None:
    cnf = claims.get("cnf")
    if isinstance(cnf, dict) and "jkt" in cnf:
        jkt = cnf["jkt"]
        # Preserve the presence of a malformed binding so it fails closed.
        return jkt if isinstance(jkt, str) else ""
    return None


def _normalize_escape(match: re.Match[str]) -> str:
    char = chr(int(match[1], 16))
    return char if char in _UNRESERVED else "%" + match[1].upper()


def _htu(uri: str) -> str:
    url = urlsplit(uri)
    host = url.hostname
    if url.scheme not in ("http", "https") or not host or url.username is not None:
        raise ValueError("Expected an absolute HTTP URI")
    port = url.port
    authority = f"[{host}]" if ":" in host else host
    if port is not None and port != (443 if url.scheme == "https" else 80):
        authority += f":{port}"
    path = quote(url.path or "/", safe="/%:@!$&'()*+,;=-._~")
    return f"{url.scheme}://{authority}{_ESCAPE.sub(_normalize_escape, path)}"


def _verify_proof(
    header_values: str | Sequence[str] | None,
    method: str | None,
    request_url: str | None,
    token: str,
    max_age: float,
) -> tuple[str, str, float]:
    values = [header_values] if isinstance(header_values, str) else list(header_values or ())
    if len(values) != 1 or not values[0].strip():
        raise _InvalidDPoPProof("Send exactly one DPoP proof")
    proof = values[0].strip()
    if len(proof) > 8192 or not _COMPACT_JWS.fullmatch(proof):
        raise _InvalidDPoPProof("The DPoP proof is malformed")

    try:
        header = jwt.get_unverified_header(proof)
        typ = header.get("typ")
        if not isinstance(typ, str) or typ.lower() != "dpop+jwt":
            raise _InvalidDPoPProof("The DPoP proof typ must be dpop+jwt")
        alg = header.get("alg")
        if not isinstance(alg, str) or alg not in DPOP_ALGORITHMS:
            raise _InvalidDPoPProof("The DPoP proof algorithm is not allowed")
        if "crit" in header or "b64" in header:
            raise _InvalidDPoPProof("The DPoP proof uses unsupported JOSE extensions")

        jwk = header.get("jwk")
        kty, crv, members = _KEY_TYPES[alg]
        if (
            not isinstance(jwk, dict)
            or _PRIVATE_MEMBERS.intersection(jwk)
            or jwk.get("kty") != kty
            or (crv is not None and jwk.get("crv") != crv)
            or jwk.get("alg") not in (None, alg)
            or any(not isinstance(jwk.get(member), str) or not jwk[member] for member in members)
        ):
            raise _InvalidDPoPProof("The DPoP proof must carry a supported public JWK")
        key = jwt.PyJWK.from_dict(jwk, algorithm=alg).key
        if isinstance(key, rsa.RSAPublicKey) and key.key_size < 2048:
            raise _InvalidDPoPProof("The DPoP RSA key must be at least 2048 bits")
        claims = json.loads(jwt.api_jws.decode_complete(proof, key, algorithms=[alg])["payload"])
    except _InvalidDPoPProof:
        raise
    except (jwt.PyJWTError, ValueError, TypeError, OverflowError, RecursionError) as exc:
        raise _InvalidDPoPProof("The DPoP proof is malformed or its signature is invalid") from exc

    if not isinstance(claims, dict):
        raise _InvalidDPoPProof("The DPoP proof claims must be a JSON object")
    jti, htu, iat = (claims.get(name) for name in ("jti", "htu", "iat"))
    if not isinstance(jti, str) or not jti or len(jti) > 256:
        raise _InvalidDPoPProof("The DPoP proof must carry a valid jti")
    if not method or claims.get("htm") != method:
        raise _InvalidDPoPProof("The DPoP proof htm does not match the request method")
    try:
        matches_url = isinstance(htu, str) and request_url is not None and _htu(htu) == _htu(request_url)
    except ValueError:
        matches_url = False
    if not matches_url:
        raise _InvalidDPoPProof("The DPoP proof htu does not match the request URI")
    now = time.time()
    if (
        not isinstance(iat, (int, float))
        or isinstance(iat, bool)
        or not now - max_age < iat <= now + max_age
    ):
        raise _InvalidDPoPProof("The DPoP proof iat is outside the accepted window")
    if not token.isascii() or not _matches(claims.get("ath"), _hash(token.encode("ascii"))):
        raise _InvalidDPoPProof("The DPoP proof ath does not match the access token")

    # RFC 7638 hashes the required members only, ordered lexicographically.
    canonical = json.dumps({member: jwk[member] for member in members}, separators=(",", ":"))
    return _hash(canonical.encode("ascii")), jti, iat + max_age
