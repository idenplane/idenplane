from __future__ import annotations

import logging
import re
import time
from typing import Any

from django.conf import settings
from django.contrib import auth
from django.contrib.auth.decorators import login_not_required
from django.http import HttpRequest, HttpResponse, HttpResponseRedirect, JsonResponse
from django.shortcuts import render, resolve_url
from django.urls import reverse
from django.utils.http import url_has_allowed_host_and_scheme
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_GET, require_POST

from idenplane.exceptions import IdenplaneError
from idenplane.integrations.django.conf import oidc_client
from idenplane.integrations.django.models import Identity
from idenplane.integrations.django.sessions import (
    current_sign_in,
    end_sessions,
    remember_sign_in,
)
from idenplane.oidc import SignInError, SignInRequest
from idenplane.verify import TokenVerificationError

logger = logging.getLogger("idenplane.django")

PENDING_KEY = "_idenplane_pending"
#: A sign-in must finish within this time, and this many can run at once in
#: one browser (several tabs).
PENDING_SECONDS = 30 * 60
MAX_PENDING = 5


@login_not_required  # or LoginRequiredMiddleware sends it to itself
@never_cache
@require_GET
def login(request: HttpRequest) -> HttpResponse:
    """Send the browser to Idenplane. ``next`` is where it comes back to.

    ``max_age`` and ``acr`` are what ``sign_in_required`` asks for. Changing
    them in the URL gains nothing: the decorator checks the result again.
    """
    current_sign_in(request)  # refuses to run without the middleware
    max_age, acr = request.GET.get("max_age", ""), request.GET.get("acr", "")
    try:
        started = oidc_client().begin(
            _callback_url(request),
            max_age=int(max_age) if re.fullmatch(r"[0-9]{1,9}", max_age) else None,
            acr=acr if re.fullmatch(r"[\x21-\x7e]{1,255}", acr) else None,
        )
    except IdenplaneError as exc:
        return _unavailable(request, exc)

    now = int(time.time())
    pending = {
        state: item
        for state, item in request.session.get(PENDING_KEY, {}).items()
        if now - item["at"] < PENDING_SECONDS
    }
    for state in list(pending)[: max(len(pending) - MAX_PENDING + 1, 0)]:
        del pending[state]
    fields = started.to_dict()
    del fields["url"]
    pending[started.state] = {"at": now, "next": _next_url(request), "request": fields}
    request.session[PENDING_KEY] = pending
    return HttpResponseRedirect(started.url)


@login_not_required
@never_cache
@require_GET
def callback(request: HttpRequest) -> HttpResponse:
    """Where Idenplane sends the browser back to."""
    current_sign_in(request)
    pending = request.session.get(PENDING_KEY, {})
    item = pending.pop(request.GET.get("state", ""), None)
    if item is None or time.time() - item["at"] >= PENDING_SECONDS:
        return _failed(request, SignInError("unknown_state", "no such sign-in in this browser"))
    request.session[PENDING_KEY] = pending  # used once, whatever happens next

    try:
        result = oidc_client().complete(
            SignInRequest(url="", **item["request"]), request.GET.dict()
        )
        user = auth.authenticate(request, idenplane=result)
    except SignInError as exc:
        return _failed(request, exc, next_url=item["next"])
    except IdenplaneError as exc:
        return _unavailable(request, exc)
    if user is None:
        return _failed(request, SignInError("user_disabled", f"{result.subject} is not active"))

    auth.login(request, user)
    identity = Identity.objects.get(issuer=result.issuer, subject=result.subject)
    remember_sign_in(request, identity, result)
    return HttpResponseRedirect(item["next"])


@login_not_required  # the session may have ended already
@never_cache
@require_POST
def logout(request: HttpRequest) -> HttpResponse:
    """Sign out here and in Idenplane. Post to it from a form with a CSRF token.

    The browser ends at ``LOGOUT_REDIRECT_URL`` (default ``/``), which must be
    registered on the client as a post-logout redirect URI.
    """
    sign_in = current_sign_in(request)
    id_token = sign_in.id_token if sign_in is not None else None
    auth.logout(request)
    target = resolve_url(settings.LOGOUT_REDIRECT_URL or "/")
    if id_token is None:
        return HttpResponseRedirect(target)
    try:
        url = oidc_client().logout_url(request.build_absolute_uri(target), id_token=id_token)
    except IdenplaneError as exc:
        logger.warning("Signed out of the application only: %s", exc)
        return HttpResponseRedirect(target)
    return HttpResponseRedirect(url)


@login_not_required
@csrf_exempt  # called by the server; the signed token is what authenticates it
@sensitive_post_parameters("logout_token")
@never_cache
@require_POST
def backchannel_logout(request: HttpRequest) -> HttpResponse:
    """The client's ``backchannelLogoutUri`` (Back-Channel Logout 1.0 §2.5)."""
    try:
        token = oidc_client().verify_logout_token(request.POST.get("logout_token", ""))
    except TokenVerificationError as exc:
        logger.warning("Refused a logout token: %s", exc)
        return JsonResponse(
            {"error": "invalid_request", "error_description": "The logout token is not valid"},
            status=400,
        )
    except IdenplaneError as exc:
        logger.error("Could not check a logout token: %s", exc)
        return JsonResponse({"error": "temporarily_unavailable"}, status=503)
    logger.info("Back-channel logout ended %d session(s)", end_sessions(token))
    return HttpResponse()


def _callback_url(request: HttpRequest) -> str:
    url: str = request.build_absolute_uri(reverse("idenplane:callback"))
    return url


def _next_url(request: HttpRequest) -> str:
    url: str = request.GET.get("next", "")
    if url_has_allowed_host_and_scheme(
        url, allowed_hosts={request.get_host()}, require_https=request.is_secure()
    ):
        return url
    return str(resolve_url(settings.LOGIN_REDIRECT_URL))


def _failed(request: HttpRequest, exc: SignInError, *, next_url: str = "") -> HttpResponse:
    logger.warning("Sign-in refused (%s): %s", exc.error, exc)
    status = 400 if exc.error in ("unknown_state", "invalid_state", "invalid_grant") else 403
    return _error_page(request, exc.error, status, next_url)


def _unavailable(request: HttpRequest, exc: IdenplaneError) -> HttpResponse:
    logger.error("Idenplane could not be reached: %s", exc)
    return _error_page(request, "temporarily_unavailable", 503)


def _error_page(request: HttpRequest, error: str, status: int, next_url: str = "") -> HttpResponse:
    context: dict[str, Any] = {"error": error, "next": next_url}
    response: HttpResponse = render(request, "idenplane/error.html", context, status=status)
    return response
