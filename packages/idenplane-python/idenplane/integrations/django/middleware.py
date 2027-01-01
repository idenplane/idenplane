from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import logout
from django.http import HttpRequest, HttpResponse

from idenplane.integrations.django.sessions import SESSION_KEY, load_sign_in


class SignInMiddleware:
    """Sets ``request.idenplane`` to the browser's Idenplane sign-in, or
    ``None``, and signs the browser out when that sign-in has ended.

    One database query per request of a user signed in through Idenplane;
    none for anyone else.
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        request.idenplane = None
        # Reading the session makes the response vary by cookie, so leave it
        # alone for a visitor without one.
        if settings.SESSION_COOKIE_NAME in request.COOKIES and SESSION_KEY in request.session:
            sign_in = load_sign_in(request)
            if sign_in is None:
                logout(request)
            else:
                request.idenplane = sign_in
                # Keep the row at least as long as a session that is extended.
                expires_at = request.session.get_expiry_date()
                if expires_at - sign_in.expires_at > timedelta(days=1):
                    sign_in.expires_at = expires_at
                    sign_in.save(update_fields=["expires_at"])
        return self.get_response(request)
