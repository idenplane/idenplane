"""The ``IDENPLANE`` setting."""

from __future__ import annotations

import functools
from typing import Any

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from idenplane.oidc import DEFAULT_SCOPES, OIDCClient

REQUIRED = ("ISSUER", "CLIENT_ID")
DEFAULTS: dict[str, Any] = {
    "CLIENT_SECRET": None,
    "SCOPES": DEFAULT_SCOPES,
    # Role -> permissions ("app.codename"). A key is a realm role, or
    # (client ID, role) for a client role.
    "ROLE_PERMISSIONS": {},
    # Roles (same keys) that set is_staff and is_superuser. None leaves the
    # flag alone; a list decides it at every sign-in.
    "STAFF_ROLES": None,
    "SUPERUSER_ROLES": None,
    # False: only users linked beforehand (idenplane_link_user) may sign in.
    "CREATE_USERS": True,
    "TIMEOUT_SECONDS": 10,
    "ALLOW_INSECURE_HTTP": False,
}


def get(name: str) -> Any:
    """A key of ``settings.IDENPLANE``, or its default."""
    configured = getattr(settings, "IDENPLANE", {})
    if name in configured:
        return configured[name]
    if name in REQUIRED:
        raise ImproperlyConfigured(f'IDENPLANE["{name}"] is required')
    return DEFAULTS[name]


@functools.lru_cache(maxsize=1)
def oidc_client() -> OIDCClient:
    """The process's client. It caches the realm's endpoints and keys."""
    try:
        return OIDCClient(
            get("ISSUER"),
            get("CLIENT_ID"),
            get("CLIENT_SECRET"),
            scopes=get("SCOPES"),
            timeout_seconds=get("TIMEOUT_SECONDS"),
            allow_insecure_http=get("ALLOW_INSECURE_HTTP"),
        )
    except ValueError as exc:
        raise ImproperlyConfigured(f"IDENPLANE: {exc}") from exc
