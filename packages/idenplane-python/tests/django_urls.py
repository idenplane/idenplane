from __future__ import annotations

from django.http import HttpRequest, HttpResponse
from django.middleware.csrf import get_token
from django.urls import include, path

from idenplane.integrations.django.decorators import sign_in_required
from idenplane.oidc import ACR_MFA


def home(request: HttpRequest) -> HttpResponse:
    return HttpResponse(request.user.get_username() or "visitor")


def public(_request: HttpRequest) -> HttpResponse:
    return HttpResponse("public")


def token(request: HttpRequest) -> HttpResponse:
    return HttpResponse(get_token(request))


@sign_in_required
def private(_request: HttpRequest) -> HttpResponse:
    return HttpResponse("private")


@sign_in_required(max_age=300, acr=ACR_MFA)
def transfer(_request: HttpRequest) -> HttpResponse:
    return HttpResponse("transferred")


@sign_in_required(max_age=300)
async def async_recent(_request: HttpRequest) -> HttpResponse:
    return HttpResponse("recent")


urlpatterns = [
    path("", home),
    path("public/", public),
    path("token/", token),
    path("private/", private),
    path("transfer/", transfer),
    path("async/", async_recent),
    path("auth/", include("idenplane.integrations.django.urls")),
]
