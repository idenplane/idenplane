"""Browser sign-in of a real Django site against a real Idenplane server."""

from __future__ import annotations

import base64
import hmac
import re
import secrets
import struct
import time
from collections.abc import Iterator
from html.parser import HTMLParser
from typing import Any
from urllib.parse import parse_qs, urljoin, urlsplit

import pytest
import requests
from test_live_server import TIMEOUT, Realm, live_url, realm  # noqa: F401 (fixtures)

from tests import django_helpers

django_helpers.configure()

from django.contrib.auth import get_user_model  # noqa: E402
from django.test import LiveServerTestCase, override_settings  # noqa: E402

from idenplane.integrations.django.conf import oidc_client  # noqa: E402
from idenplane.integrations.django.models import SignInSession  # noqa: E402
from idenplane.oidc import ACR_MFA, ACR_PASSWORD  # noqa: E402

pytestmark = pytest.mark.live


@pytest.fixture(scope="module", autouse=True)
def django_database() -> Iterator[None]:
    with django_helpers.test_database():
        yield


class Forms(HTMLParser):
    """Every form of a page: its action, its hidden fields and all field names."""

    def __init__(self, page: requests.Response) -> None:
        super().__init__()
        self.forms: list[tuple[str, dict[str, str], set[str]]] = []
        self.feed(page.text)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {name: value or "" for name, value in attrs}
        if tag == "form":
            self.forms.append((values.get("action", ""), {}, set()))
        elif tag == "input" and self.forms:
            _, hidden, names = self.forms[-1]
            names.add(values.get("name", ""))
            if values.get("type") == "hidden":
                hidden[values["name"]] = values.get("value", "")


class Browser(requests.Session):
    """Follows redirects and submits forms, as a person's browser would."""

    def request(self, *args: Any, **kwargs: Any) -> requests.Response:
        kwargs.setdefault("timeout", TIMEOUT)
        return super().request(*args, **kwargs)

    def get_redirect_target(self, resp: requests.Response) -> str | None:
        # Browsers send Secure cookies to a loopback address over HTTP; requests doesn't.
        self.trust_loopback(resp)
        return super().get_redirect_target(resp)

    def trust_loopback(self, resp: requests.Response) -> None:
        assert urlsplit(resp.url).hostname in ("localhost", "127.0.0.1"), resp.url
        for cookie in [*self.cookies, *resp.cookies]:
            cookie.secure = False

    def submit(self, page: requests.Response, having: str, **values: str) -> requests.Response:
        """Submit the page's first form with a field named ``having``."""
        self.trust_loopback(page)
        found = [form for form in Forms(page).forms if having in form[2]]
        assert found, (having, page.status_code, page.url, page.text[:2000])
        action, hidden, _ = found[0]
        return self.post(urljoin(page.url, action), data={**hidden, **values})


def totp(secret: str, step: int = 0) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    digest = hmac.digest(key, struct.pack(">Q", int(time.time()) // 30 + step), "sha1")
    offset = digest[-1] & 15
    number = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{number % 10**6:06}"


class DjangoSignInTests(LiveServerTestCase):
    host = "127.0.0.1"
    realm: Realm

    @pytest.fixture(autouse=True)
    def _client(self, realm: Realm) -> Iterator[None]:  # noqa: F811
        self.realm = realm
        site = self.live_server_url
        client = realm.admin(
            "POST",
            "/clients",
            {
                "clientId": "shop",
                "clientType": "CONFIDENTIAL",
                "grantTypes": ["authorization_code"],
                "redirectUris": [f"{site}/auth/callback/"],
                "postLogoutRedirectUris": [f"{site}/"],
                "backchannelLogoutUri": f"{site}/auth/backchannel-logout/",
            },
        ).json()
        self.password = f"Live-42!{secrets.token_hex(12)}"
        self.uid = realm.sdk.users.create(
            {
                "username": "alice",
                "email": "alice@example.com",
                "firstName": "Alice",
                "emailVerified": True,
            }
        )["id"]
        realm.sdk.users.reset_password(self.uid, self.password, temporary=False)
        realm.sdk.roles.create({"name": "editor"})
        realm.admin("POST", f"/users/{self.uid}/role-mappings/realm", {"roleNames": ["editor"]})
        configured = {
            **django_helpers.IDENPLANE,
            "ISSUER": realm.issuer,
            "CLIENT_SECRET": client["clientSecret"],
        }
        oidc_client.cache_clear()
        with override_settings(IDENPLANE=configured):
            yield
        oidc_client.cache_clear()

    def open(self, browser: Browser, path: str) -> requests.Response:
        page = browser.get(f"{self.live_server_url}{path}")
        browser.trust_loopback(page)
        return page

    def enter_password(self, browser: Browser, page: requests.Response) -> requests.Response:
        assert page.url.startswith(f"{self.realm.issuer}/login"), page.url
        return browser.submit(page, "password", username="alice", password=self.password)

    def sign_in(self, browser: Browser) -> None:
        page = self.enter_password(browser, self.open(browser, "/private/"))
        assert (page.url, page.text) == (f"{self.live_server_url}/private/", "private")
        assert self.open(browser, "/").text == "alice"

    def test_signs_in_with_roles(self) -> None:
        self.sign_in(Browser())
        user = get_user_model().objects.get()
        assert (user.first_name, user.email) == ("Alice", "alice@example.com")
        assert user.idenplane_identities.get().subject == self.uid
        assert user.has_perm("auth.change_group") and not user.has_perm("auth.delete_group")
        assert SignInSession.objects.get().acr == ACR_PASSWORD

    def test_signs_out_of_both(self) -> None:
        browser = Browser()
        self.sign_in(browser)
        # The test site has no page with a sign-out button, so take the token it would hold.
        self.open(browser, "/token/")
        page = browser.post(
            f"{self.live_server_url}/auth/logout/",
            data={"csrfmiddlewaretoken": browser.cookies["csrftoken"]},
        )
        assert (page.url, page.text) == (f"{self.live_server_url}/", "visitor")
        # Idenplane asks for the password again: its session ended too.
        assert "/login" in self.open(browser, "/private/").url

    def test_the_server_ends_the_django_session(self) -> None:
        """A sign-out elsewhere reaches Django as a back-channel logout."""
        browser, other = Browser(), Browser()
        self.sign_in(browser)
        ended = SignInSession.objects.get()
        self.sign_in(other)
        # Another application of the same browser signs out of Idenplane.
        response = requests.get(
            f"{self.realm.issuer}/protocol/openid-connect/logout",
            params={"id_token_hint": ended.id_token, "client_id": "shop"},
            timeout=TIMEOUT,
        )
        assert response.status_code < 400, response.text
        for _ in range(50):
            if not SignInSession.objects.filter(pk=ended.pk).exists():
                break
            time.sleep(0.2)
        assert self.open(browser, "/").text == "visitor"
        assert self.open(other, "/").text == "alice"

    def test_max_age_asks_for_the_password_again(self) -> None:
        browser = Browser()
        self.sign_in(browser)
        first = SignInSession.objects.get().auth_time
        time.sleep(2.1)
        page = self.open(browser, "/auth/login/?next=/private/&max_age=1")
        page = self.enter_password(browser, page)
        assert page.text == "private"
        again = SignInSession.objects.get().auth_time
        assert first is not None and again is not None and again > first

    def test_step_up_to_a_second_factor(self) -> None:
        browser = Browser()
        self.sign_in(browser)
        # No second factor yet: whether the server asks to enrol or signs in with the
        # password only, the view stays closed.
        page = self.open(browser, "/transfer/")
        if "/login" in page.url:
            page = self.enter_password(browser, page)
        assert page.text != "transferred"
        assert self.open(browser, "/").text == "alice"

        page = browser.get(f"{self.realm.issuer}/account/totp-setup")
        found = re.search(r"<code[^>]*>([A-Z2-7]+)</code>", page.text)
        assert found, (page.url, page.text[:2000])
        secret = found[1]
        page = browser.submit(page, "code", code=totp(secret))
        assert page.ok, page.text[:2000]

        page = self.open(browser, "/transfer/")
        if urlsplit(page.url).path.endswith("/login"):
            page = self.enter_password(browser, page)
        assert page.url.endswith("/totp"), (page.url, page.text[:2000])
        # A code works once, so use the next one.
        page = browser.submit(page, "code", code=totp(secret, 1))
        assert (page.url, page.text) == (f"{self.live_server_url}/transfer/", "transferred")
        assert SignInSession.objects.get().acr == ACR_MFA

    def test_a_cancelled_or_forged_callback(self) -> None:
        browser = Browser()
        start = browser.get(
            f"{self.live_server_url}/auth/login/?next=/private/", allow_redirects=False
        )
        [state] = parse_qs(urlsplit(start.headers["Location"]).query)["state"]
        callback = f"{self.live_server_url}/auth/callback/"
        forged = browser.get(callback, params={"code": "forged", "state": state})
        assert forged.status_code == 400
        assert self.open(browser, "/").text == "visitor"
