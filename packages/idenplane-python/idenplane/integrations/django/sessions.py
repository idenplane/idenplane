"""The link between a Django session and an Idenplane sign-in."""

from __future__ import annotations

import uuid
from typing import Any

from django.core.exceptions import ImproperlyConfigured
from django.http import HttpRequest

from idenplane.integrations.django.models import Identity, SignInSession
from idenplane.oidc import LogoutToken, SignInResult

SESSION_KEY = "_idenplane_sign_in"


def current_sign_in(request: HttpRequest) -> SignInSession | None:
    """The request's Idenplane sign-in; ``None`` for a visitor or a user
    signed in another way."""
    try:
        sign_in: SignInSession | None = request.idenplane
    except AttributeError:
        raise ImproperlyConfigured(
            "Add idenplane.integrations.django.middleware.SignInMiddleware to MIDDLEWARE"
        ) from None
    return sign_in


def load_sign_in(request: HttpRequest) -> SignInSession | None:
    try:
        key = uuid.UUID(request.session[SESSION_KEY])
    except (KeyError, TypeError, ValueError, AttributeError):
        return None
    sign_in: SignInSession | None = (
        SignInSession.objects.filter(pk=key).select_related("identity").first()
    )
    return sign_in


def remember_sign_in(request: HttpRequest, identity: Identity, result: SignInResult) -> None:
    """Record the sign-in. Call it after ``django.contrib.auth.login``."""
    previous = request.session.get(SESSION_KEY)
    sign_in = SignInSession.objects.create(
        identity=identity,
        sid=result.session_id or "",
        acr=result.acr or "",
        auth_time=result.auth_time,
        issued_at=result.issued_at,
        id_token=result.id_token,
        expires_at=request.session.get_expiry_date(),
    )
    request.session[SESSION_KEY] = str(sign_in.pk)
    request.idenplane = sign_in
    if previous:
        SignInSession.objects.filter(pk=previous).delete()


def forget_sign_in(request: HttpRequest | None = None, **_: Any) -> None:
    """Receiver of ``user_logged_out``, sent before the session is flushed."""
    session = getattr(request, "session", None)
    key = session.get(SESSION_KEY) if session is not None else None
    if key:
        SignInSession.objects.filter(pk=key).delete()
        request.idenplane = None  # type: ignore[union-attr]


def end_sessions(token: LogoutToken) -> int:
    """End the sessions a logout token names; returns how many there were.

    Only sessions issued before the token end, so replaying a token that names
    only the user cannot end a sign-in that came after it.
    """
    sessions = SignInSession.objects.filter(
        identity__issuer=token.issuer, issued_at__lte=token.issued_at
    )
    if token.subject is not None:
        sessions = sessions.filter(identity__subject=token.subject)
    if token.session_id is not None:
        sessions = sessions.filter(sid=token.session_id)
    ended: int = sessions.delete()[0]
    return ended
