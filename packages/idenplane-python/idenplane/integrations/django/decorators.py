from __future__ import annotations

import functools
from collections.abc import Callable
from typing import Any, TypeVar, overload

from asgiref.sync import iscoroutinefunction
from django.http import HttpRequest, HttpResponse, HttpResponseRedirect
from django.urls import reverse
from django.utils.http import urlencode

from idenplane.integrations.django.conf import oidc_client
from idenplane.integrations.django.sessions import current_sign_in
from idenplane.oidc import satisfies_acr

__all__ = ["sign_in_required"]

F = TypeVar("F", bound=Callable[..., Any])


@overload
def sign_in_required(view: F) -> F: ...
@overload
def sign_in_required(
    view: None = None, *, max_age: int | None = None, acr: str | None = None
) -> Callable[[F], F]: ...
def sign_in_required(
    view: F | None = None, *, max_age: int | None = None, acr: str | None = None
) -> F | Callable[[F], F]:
    """Decorate a view so that it runs only for a signed-in user.

    With ``max_age`` the user must have signed in to Idenplane at most that
    many seconds ago, and with ``acr`` at that assurance level or a higher
    one (:data:`idenplane.oidc.ACR_MFA`). Otherwise the browser goes to
    Idenplane to sign in again, or to add the second factor, and comes back to
    the same URL with ``GET``. So also decorate the page that has the form, not
    only the view that receives it.

    With either argument, a user signed in another way than through Idenplane
    has to sign in there.
    """
    if max_age is not None and max_age < 1:
        raise ValueError("max_age must be at least 1 second")

    def redirect(request: HttpRequest) -> HttpResponse:
        query: dict[str, Any] = {"next": request.get_full_path()}
        if max_age is not None:
            query["max_age"] = max_age
        if acr is not None:
            query["acr"] = acr
        return HttpResponseRedirect(f"{reverse('idenplane:login')}?{urlencode(query)}")

    def allowed(request: HttpRequest, user: Any) -> bool:
        if not user.is_authenticated:
            return False
        if max_age is None and acr is None:
            return True
        sign_in = current_sign_in(request)
        if sign_in is None:
            return False
        if max_age is not None and not oidc_client().is_recent(sign_in.auth_time, max_age):
            return False
        return acr is None or satisfies_acr(sign_in.acr, acr)

    def decorator(view: F) -> F:
        if iscoroutinefunction(view):

            async def async_wrapper(request: HttpRequest, *args: Any, **kwargs: Any) -> Any:
                if not allowed(request, await request.auser()):
                    return redirect(request)
                return await view(request, *args, **kwargs)

            return functools.wraps(view)(async_wrapper)  # type: ignore[return-value]

        def wrapper(request: HttpRequest, *args: Any, **kwargs: Any) -> Any:
            if not allowed(request, request.user):
                return redirect(request)
            return view(request, *args, **kwargs)

        return functools.wraps(view)(wrapper)  # type: ignore[return-value]

    return decorator if view is None else decorator(view)
