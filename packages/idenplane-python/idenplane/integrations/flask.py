"""Flask integration: a view decorator that requires an Idenplane access token.

Install with ``pip install "idenplane[flask]"``::

    from flask import Flask
    from idenplane.integrations.flask import current_claims, require_token
    from idenplane.verify import TokenVerifier

    verifier = TokenVerifier(
        "https://auth.example.com/realms/my-realm", audience="my-spa"
    )
    app = Flask(__name__)

    @app.get("/orders")
    @require_token(verifier, scopes=["orders:read"])
    def list_orders():
        return {"user": current_claims().subject}

A refused request gets a JSON ``{"error": ..., "error_description": ...}``
answer with status ``401``/``400``/``403``/``503`` and the
``WWW-Authenticate`` header (RFC 6750 §3).
"""

from __future__ import annotations

import functools
from collections.abc import Callable, Mapping, Sequence
from typing import Any, TypeVar, cast

from flask import g, jsonify, request

from idenplane.verify import AccessTokenClaims, AuthorizationError, TokenVerifier, pem_to_der

__all__ = ["current_claims", "require_token"]

F = TypeVar("F", bound=Callable[..., Any])

_G_KEY = "idenplane_claims"


def _client_certificate() -> bytes | None:
    """The client certificate the WSGI server put in ``SSL_CLIENT_CERT``
    (Werkzeug's server does, with an ``ssl_context`` that requests one)."""
    pem = request.environ.get("SSL_CLIENT_CERT")
    return pem_to_der(pem) if isinstance(pem, str) and pem else None


def _request_url() -> str:
    # WSGI PATH_INFO is decoded. Use the original request target when exposed
    # by the server so encoded reserved characters remain distinct.
    target = request.environ.get("RAW_URI") or request.environ.get("REQUEST_URI")
    if isinstance(target, str) and target.startswith("/"):
        return request.host_url.rstrip("/") + target
    return request.url


def require_token(
    verifier: TokenVerifier,
    *,
    scopes: Sequence[str] = (),
    realm_roles: Sequence[str] = (),
    client_roles: Mapping[str, Sequence[str]] | None = None,
) -> Callable[[F], F]:
    """Decorate a view so that it runs only with a valid access token.

    The token must have every one of ``scopes``; the user every one of
    ``realm_roles`` and, for each client ID in ``client_roles``, every one of
    its roles. The view reads the claims with :func:`current_claims`.
    """
    scopes, realm_roles = tuple(scopes), tuple(realm_roles)
    client_roles = {k: tuple(v) for k, v in (client_roles or {}).items()}

    def decorator(view: F) -> F:
        @functools.wraps(view)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            try:
                claims = verifier.authorize(
                    request.headers.getlist("Authorization"),
                    scopes=scopes,
                    realm_roles=realm_roles,
                    client_roles=client_roles,
                    certificate=_client_certificate(),
                    dpop_proof=request.headers.getlist("DPoP"),
                    method=request.method,
                    url=_request_url() if verifier.dpop_enabled else None,
                )
            except AuthorizationError as exc:
                response = jsonify(exc.to_dict())
                response.status_code = exc.status_code or 401
                response.headers.update(exc.headers)
                response.headers["Cache-Control"] = "no-store"
                return response
            setattr(g, _G_KEY, claims)
            return view(*args, **kwargs)

        return cast(F, wrapper)

    return decorator


def current_claims() -> AccessTokenClaims:
    """The claims of the request's token, inside a :func:`require_token` view.

    Raises:
        RuntimeError: Outside a view decorated with :func:`require_token`.
    """
    claims = g.get(_G_KEY)
    if not isinstance(claims, AccessTokenClaims):
        raise RuntimeError(
            "current_claims() is only available in a view decorated with require_token"
        )
    return claims
