"""FastAPI integration: a dependency that requires an Idenplane access token.

Install with ``pip install "idenplane[fastapi]"``::

    from fastapi import Depends, FastAPI
    from idenplane.integrations.fastapi import require_token
    from idenplane.verify import AccessTokenClaims, TokenVerifier

    verifier = TokenVerifier(
        "https://auth.example.com/realms/my-realm", audience="my-spa"
    )
    app = FastAPI()

    @app.get("/orders")
    def list_orders(
        claims: AccessTokenClaims = Depends(require_token(verifier, scopes=["orders:read"])),
    ) -> list[str]:
        return [claims.subject or ""]

The dependency answers ``401``/``400``/``403``/``503`` with an
``HTTPException`` that carries the ``WWW-Authenticate`` header (RFC 6750 §3)
and ``{"error": ..., "error_description": ...}`` as its ``detail``. It is a
plain function, so FastAPI runs it in its thread pool: fetching the keys never
blocks the event loop.
"""

from __future__ import annotations

import ssl
from collections.abc import Callable, Mapping, Sequence
from urllib.parse import urlsplit

from fastapi import HTTPException, Request

from idenplane.verify import AccessTokenClaims, AuthorizationError, TokenVerifier

__all__ = ["require_token"]


def _client_certificate(request: Request) -> bytes | None:
    """The client certificate, from the ASGI TLS extension when the server
    provides it (e.g. Hypercorn)."""
    tls = request.scope.get("extensions", {}).get("tls", {})
    chain = tls.get("client_cert_chain") if isinstance(tls, dict) else None
    if chain:
        return ssl.PEM_cert_to_DER_cert(chain[0])
    return None


def _request_url(request: Request) -> str:
    url = str(request.url)
    raw_path = request.scope.get("raw_path")
    if isinstance(raw_path, bytes) and raw_path.startswith(b"/"):
        try:
            origin = urlsplit(url)
        except ValueError:
            return url
        return f"{origin.scheme}://{origin.netloc}{raw_path.decode('latin-1')}"
    return url


def require_token(
    verifier: TokenVerifier,
    *,
    scopes: Sequence[str] = (),
    realm_roles: Sequence[str] = (),
    client_roles: Mapping[str, Sequence[str]] | None = None,
) -> Callable[[Request], AccessTokenClaims]:
    """Return a dependency that verifies the request's access token.

    The dependency returns the token's :class:`AccessTokenClaims`. The token
    must have every one of ``scopes``; the user every one of ``realm_roles``
    and, for each client ID in ``client_roles``, every one of its roles.
    """
    scopes, realm_roles = tuple(scopes), tuple(realm_roles)
    client_roles = {k: tuple(v) for k, v in (client_roles or {}).items()}

    def idenplane_token(request: Request) -> AccessTokenClaims:
        try:
            return verifier.authorize(
                request.headers.getlist("authorization"),
                scopes=scopes,
                realm_roles=realm_roles,
                client_roles=client_roles,
                certificate=_client_certificate(request),
                dpop_proof=request.headers.getlist("dpop"),
                method=request.method,
                url=_request_url(request) if verifier.dpop_enabled else None,
            )
        except AuthorizationError as exc:
            raise HTTPException(
                status_code=exc.status_code or 401,
                detail=exc.to_dict(),
                headers=exc.headers or None,
            ) from exc

    return idenplane_token
