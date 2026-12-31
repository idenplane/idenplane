"""``manage.py check``: mistakes that would break sign-in or, worse, weaken it."""

from __future__ import annotations

from typing import Any

from django.conf import settings
from django.contrib.auth import load_backend
from django.core.checks import CheckMessage, Error
from django.core.exceptions import ImproperlyConfigured

from idenplane.integrations.django import conf
from idenplane.integrations.django.backends import IdenplaneBackend

MIDDLEWARE = "idenplane.integrations.django.middleware.SignInMiddleware"
AUTH_MIDDLEWARE = "django.contrib.auth.middleware.AuthenticationMiddleware"


def check_settings(**_: Any) -> list[CheckMessage]:
    errors: list[CheckMessage] = []

    configured = getattr(settings, "IDENPLANE", None)
    if not isinstance(configured, dict):
        return [Error("settings.IDENPLANE is missing or not a dict.", id="idenplane.E001")]
    unknown = sorted(set(configured) - {*conf.REQUIRED, *conf.DEFAULTS})
    if unknown:
        errors.append(Error(f"IDENPLANE has unknown keys: {unknown}.", id="idenplane.E002"))
    try:
        conf.oidc_client()
    except ImproperlyConfigured as exc:
        errors.append(Error(str(exc), id="idenplane.E003"))

    installed = list(settings.MIDDLEWARE)
    if MIDDLEWARE not in installed:
        errors.append(
            Error(
                f"{MIDDLEWARE} is not in MIDDLEWARE.",
                hint="Without it, signing out of Idenplane cannot end the Django session.",
                id="idenplane.E004",
            )
        )
    elif AUTH_MIDDLEWARE not in installed[: installed.index(MIDDLEWARE)]:
        errors.append(
            Error(f"{MIDDLEWARE} must come after {AUTH_MIDDLEWARE}.", id="idenplane.E005")
        )

    backends = [load_backend(path) for path in settings.AUTHENTICATION_BACKENDS]
    if not any(isinstance(backend, IdenplaneBackend) for backend in backends):
        errors.append(
            Error(
                "AUTHENTICATION_BACKENDS has no IdenplaneBackend.",
                hint='Add "idenplane.integrations.django.backends.IdenplaneBackend".',
                id="idenplane.E006",
            )
        )
    if str(settings.SESSION_COOKIE_SAMESITE).lower() == "strict":
        errors.append(
            Error(
                'SESSION_COOKIE_SAMESITE is "Strict".',
                hint='The browser comes back from Idenplane without the session. Use "Lax".',
                id="idenplane.E007",
            )
        )

    permissions = conf.get("ROLE_PERMISSIONS")
    if not isinstance(permissions, dict) or not all(
        _is_role(role)
        and isinstance(names, (list, tuple, set, frozenset))
        and all(isinstance(n, str) and "." in n for n in names)
        for role, names in permissions.items()
    ):
        errors.append(
            Error(
                "IDENPLANE['ROLE_PERMISSIONS'] must map each role to a list of "
                '"app_label.codename" permissions.',
                id="idenplane.E008",
            )
        )
    for name in ("STAFF_ROLES", "SUPERUSER_ROLES"):
        roles = conf.get(name)
        if roles is not None and not (
            isinstance(roles, (list, tuple, set, frozenset)) and all(map(_is_role, roles))
        ):
            errors.append(
                Error(f"IDENPLANE['{name}'] must be a list of roles.", id="idenplane.E009")
            )
    return errors


def _is_role(role: object) -> bool:
    if isinstance(role, tuple):
        return len(role) == 2 and all(isinstance(part, str) and part for part in role)
    return isinstance(role, str) and bool(role)
