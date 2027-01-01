"""The Django integration against a fake realm (tests/live has a real one)."""

from __future__ import annotations

import time
from collections.abc import Iterator
from io import StringIO
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest

from . import django_helpers as helpers

helpers.configure()

import requests  # noqa: E402
from django.conf import settings  # noqa: E402
from django.contrib.auth import get_user_model  # noqa: E402
from django.contrib.auth.models import Group, Permission  # noqa: E402
from django.core.management import CommandError, call_command  # noqa: E402
from django.db import connection  # noqa: E402
from django.test import Client, TestCase, override_settings  # noqa: E402
from django.test.utils import CaptureQueriesContext  # noqa: E402

from idenplane.integrations.django.checks import check_settings  # noqa: E402
from idenplane.integrations.django.models import Identity, SignInSession  # noqa: E402
from idenplane.integrations.django.sessions import SESSION_KEY  # noqa: E402

from .verify_helpers import ISSUER, rsa_signer  # noqa: E402

User = get_user_model()
MFA = "urn:idenplane:acr:mfa"


@pytest.fixture(scope="module", autouse=True)
def django_database() -> Iterator[None]:
    with helpers.test_database():
        yield


def settings_with(**changes: Any) -> dict[str, Any]:
    return {**helpers.IDENPLANE, **changes}


class RealmTestCase(TestCase):
    realm: helpers.SignInRealm

    def setUp(self) -> None:
        context = helpers.sign_in_realm()
        self.realm = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)

    def start(self, client: Client | None = None, **query: Any) -> str:
        response = (client or self.client).get("/auth/login/", query)
        assert response.status_code == 302, response.content
        url: str = response["Location"]
        return url

    def finish(self, url: str, client: Client | None = None, **changes: str) -> Any:
        params = {**self.realm.approve(url), **changes}
        return (client or self.client).get("/auth/callback/", params)

    def sign_in(self, client: Client | None = None, **query: Any) -> Any:
        response = self.finish(self.start(client, **query), client)
        assert response.status_code == 302, response.content
        return response

    def whoami(self, client: Client | None = None) -> str:
        text: str = (client or self.client).get("/").content.decode()
        return text

    def send_logout(self, token: str) -> Any:
        return Client(enforce_csrf_checks=True).post(
            "/auth/backchannel-logout/", {"logout_token": token}
        )


class SignInTests(RealmTestCase):
    def test_signs_in_and_returns_to_next(self) -> None:
        url = self.start(next="/private/?page=2")
        query = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        assert url.startswith(helpers.AUTH_URI + "?")
        assert query["response_type"] == "code"
        assert query["code_challenge_method"] == "S256"
        assert query["redirect_uri"] == "http://testserver/auth/callback/"
        assert query["scope"] == "openid profile email roles"
        assert "max_age" not in query and "acr_values" not in query

        response = self.finish(url)
        assert response["Location"] == "/private/?page=2"
        assert "no-store" in response["Cache-Control"]
        assert self.whoami() == "alice"
        user = User.objects.get()
        assert (user.first_name, user.email) == ("Alice", "alice@example.com")
        assert not user.has_usable_password()
        assert not user.is_staff and not user.is_superuser
        identity = Identity.objects.get()
        assert (identity.user, identity.issuer, identity.subject) == (user, ISSUER, "user-1")
        # The browser's session holds no token.
        assert "eyJ" not in str(dict(self.client.session.items()))

    def test_session_key_changes_at_sign_in(self) -> None:
        url = self.start()
        before = self.client.session.session_key
        self.finish(url)
        assert self.client.session.session_key != before

    def test_next_never_leaves_the_site(self) -> None:
        for target in (
            "https://evil.example/",
            "//evil.example/",
            "/\\evil.example",
            "javascript:alert(1)",
            "",
        ):
            assert self.sign_in(next=target)["Location"] == "/", target

    def test_wrong_state_is_refused(self) -> None:
        response = self.finish(self.start(), state="attacker")
        assert response.status_code == 400
        assert self.realm.token_requests == []
        assert self.whoami() == "visitor"

    def test_a_callback_of_another_browser_is_refused(self) -> None:
        # Login CSRF: the attacker's own callback opened in the victim's browser.
        params = self.realm.approve(self.start(Client()))
        assert self.client.get("/auth/callback/", params).status_code == 400
        assert self.realm.token_requests == []
        assert self.whoami() == "visitor"

    def test_a_callback_works_once(self) -> None:
        params = self.realm.approve(self.start())
        assert self.client.get("/auth/callback/", params).status_code == 302
        self.client.post("/auth/logout/")
        assert self.client.get("/auth/callback/", params).status_code == 400
        assert len(self.realm.token_requests) == 1
        assert self.whoami() == "visitor"

    def test_a_used_code_is_refused(self) -> None:
        first = self.realm.approve(self.start())
        assert self.client.get("/auth/callback/", first).status_code == 302
        self.client.post("/auth/logout/")
        response = self.finish(self.start(), code=first["code"])
        assert response.status_code == 400
        assert self.whoami() == "visitor"

    def test_an_old_sign_in_is_refused(self) -> None:
        url = self.start()
        with pytest.MonkeyPatch.context() as patch:
            later = time.time() + 31 * 60
            patch.setattr("idenplane.integrations.django.views.time.time", lambda: later)
            assert self.finish(url).status_code == 400

    def test_tabs_can_sign_in_side_by_side(self) -> None:
        urls = [self.start(next=f"/private/?tab={i}") for i in range(7)]
        # The oldest ones are dropped, so the session cannot grow for ever.
        assert self.finish(urls[0]).status_code == 400
        assert self.finish(urls[5])["Location"] == "/private/?tab=5"
        assert self.finish(urls[6])["Location"] == "/private/?tab=6"

    def test_bad_id_tokens_are_refused(self) -> None:
        now = int(time.time())
        for changes in (
            {"nonce": "another"},
            {"nonce": None},
            {"iss": "https://evil.example/realms/test"},
            {"aud": "another-client"},
            {"aud": ["shop", "other"], "azp": None},
            {"azp": "another-client"},
            {"exp": now - 60},
            {"iat": now + 600},
            {"typ": "Bearer"},
            {"sub": None},
        ):
            self.realm.id_claims = changes
            response = self.finish(self.start())
            assert response.status_code == 403, changes
            assert self.whoami() == "visitor", changes
        assert not User.objects.exists()

    def test_an_id_token_signed_with_another_key_is_refused(self) -> None:
        self.realm.id_signer = rsa_signer(index=1)
        assert self.finish(self.start()).status_code == 403
        assert self.whoami() == "visitor"

    def test_an_access_token_of_another_user_is_refused(self) -> None:
        self.realm.access_claims = {"sub": "user-2"}
        assert self.finish(self.start()).status_code == 403

    def test_another_issuer_in_the_callback_is_refused(self) -> None:
        response = self.finish(self.start(), iss="https://evil.example/realms/test")
        assert response.status_code == 403
        assert self.realm.token_requests == []

    def test_an_error_answer_shows_a_page_without_details(self) -> None:
        url = self.start(next="/private/")
        response = self.client.get(
            "/auth/callback/",
            {
                "state": self.realm.approve(url)["state"],
                "error": "access_denied",
                "error_description": "<script>internal</script>",
            },
        )
        assert response.status_code == 403
        assert b"cancelled" in response.content
        assert b"internal" not in response.content
        assert b"/auth/login/?next=%2Fprivate%2F" in response.content

    def test_an_unreachable_server_is_a_503(self) -> None:
        url = self.start()
        self.realm.mock.replace(
            "POST", helpers.TOKEN_URI, body=requests.ConnectionError("10.0.0.5 refused")
        )
        response = self.finish(url)
        assert response.status_code == 503
        assert b"10.0.0.5" not in response.content

    def test_a_public_client_sends_its_id(self) -> None:
        with override_settings(IDENPLANE=settings_with(CLIENT_SECRET=None)):
            self.sign_in()
        assert self.realm.token_requests[0]["client_id"] == "shop"


class UserTests(RealmTestCase):
    def test_a_later_sign_in_finds_the_same_user(self) -> None:
        self.sign_in()
        self.realm.id_claims = {"preferred_username": "alice2", "email": "new@example.com"}
        self.sign_in(Client())
        user = User.objects.get()
        assert (user.username, user.email) == ("alice", "new@example.com")

    def test_never_links_by_username_or_email(self) -> None:
        local = User.objects.create_user("Alice", "alice@example.com", "pw", is_superuser=True)
        self.sign_in()
        assert self.whoami() == "alice-user-1"
        created = User.objects.get(username="alice-user-1")
        assert created.pk != local.pk and not created.is_superuser
        # The address stays with the user that has it.
        assert created.email == ""

    def test_the_same_subject_of_another_issuer_is_another_user(self) -> None:
        other = User.objects.create_user("other")
        Identity.objects.create(user=other, issuer="https://other.example", subject="user-1")
        self.sign_in()
        assert self.whoami() == "alice"

    def test_an_unverified_email_is_not_copied(self) -> None:
        self.realm.id_claims = {"email_verified": False}
        self.sign_in()
        assert User.objects.get().email == ""

    def test_an_invalid_username_is_replaced(self) -> None:
        for name in ("not a username", None, ""):
            self.realm.id_claims = {"preferred_username": name, "sub": f"sub-{name}"}
            self.realm.access_claims = {"sub": f"sub-{name}"}
            client = Client()
            self.sign_in(client)
            assert self.whoami(client).startswith("user-sub-")

    def test_a_disabled_user_is_refused(self) -> None:
        self.sign_in()
        User.objects.update(is_active=False)
        client = Client()
        assert self.finish(self.start(client), client).status_code == 403
        assert self.whoami(client) == "visitor"
        assert self.whoami() == "visitor"

    def test_existing_users_can_be_linked(self) -> None:
        bob = User.objects.create_user("bob")
        User.objects.create_user("carol")
        with override_settings(IDENPLANE=settings_with(CREATE_USERS=False)):
            assert self.finish(self.start()).status_code == 403
            assert not Identity.objects.exists()
            for _ in range(2):
                call_command("idenplane_link_user", "bob", "user-1", stdout=StringIO())
            with pytest.raises(CommandError, match="already linked"):
                call_command("idenplane_link_user", "carol", "user-1")
            with pytest.raises(CommandError, match="no user"):
                call_command("idenplane_link_user", "nobody", "user-2")
            self.sign_in()
        assert self.whoami() == "bob"
        assert Identity.objects.get().user == bob


class RoleTests(RealmTestCase):
    def roles(self, realm: list[str], client: list[str]) -> None:
        self.realm.access_claims = {
            "realm_access": {"roles": realm},
            "resource_access": {"shop": {"roles": client}},
        }

    def test_roles_give_permissions(self) -> None:
        self.roles(["editor", "unmapped"], ["manager"])
        self.sign_in()
        user = User.objects.get()
        assert user.get_all_permissions() == {"auth.change_group", "auth.delete_group"}
        assert user.has_perm("auth.change_group") and user.has_module_perms("auth")
        assert not user.has_perm("auth.add_group")
        assert not user.has_perm("auth.change_group", Group())
        # Nothing is written to the user's own permissions.
        assert not user.user_permissions.exists()

    def test_a_client_role_is_not_a_realm_role(self) -> None:
        self.roles(["manager"], ["editor"])
        self.sign_in()
        assert User.objects.get().get_all_permissions() == set()

    def test_a_removed_role_is_gone_at_the_next_sign_in(self) -> None:
        self.roles(["editor"], [])
        self.sign_in()
        assert User.objects.get().has_perm("auth.change_group")
        self.roles([], [])
        self.sign_in()
        assert not User.objects.get().has_perm("auth.change_group")

    def test_a_disabled_user_has_no_permissions(self) -> None:
        self.roles(["editor"], [])
        self.sign_in()
        User.objects.update(is_active=False)
        assert User.objects.get().get_all_permissions() == set()

    def test_django_permissions_still_count_beside_model_backend(self) -> None:
        self.roles(["editor"], [])
        self.sign_in()
        user = User.objects.get()
        user.user_permissions.add(Permission.objects.get(codename="add_group"))
        ours = "idenplane.integrations.django.backends.IdenplaneBackend"
        model = "django.contrib.auth.backends.ModelBackend"
        for backends in ([ours], [ours, model], [model, ours]):
            with override_settings(AUTHENTICATION_BACKENDS=backends):
                found = User.objects.get().get_all_permissions()
                assert found == {"auth.change_group", "auth.add_group"}, backends

    def test_staff_and_superuser_follow_the_roles_when_configured(self) -> None:
        User.objects.create_user("root", is_staff=True, is_superuser=True)
        call_command("idenplane_link_user", "root", "user-1", stdout=StringIO())
        self.sign_in()
        user = User.objects.get()
        assert user.is_staff and user.is_superuser  # not configured: left alone
        configured = settings_with(STAFF_ROLES=[("shop", "manager")], SUPERUSER_ROLES=["root"])
        with override_settings(IDENPLANE=configured):
            self.roles([], ["manager"])
            self.sign_in()
            user.refresh_from_db()
            assert user.is_staff and not user.is_superuser
            self.roles([], [])
            self.sign_in()
            user.refresh_from_db()
            assert not user.is_staff


class SignInRequiredTests(RealmTestCase):
    def step_up(self, path: str = "/transfer/") -> str:
        response = self.client.get(path)
        assert response.status_code == 302
        location: str = response["Location"]
        assert location.startswith("/auth/login/?")
        url: str = self.client.get(location)["Location"]
        return url

    def test_a_visitor_signs_in_and_comes_back(self) -> None:
        response = self.client.get("/private/?a=1")
        assert response["Location"] == "/auth/login/?next=%2Fprivate%2F%3Fa%3D1"
        url = self.client.get(response["Location"])["Location"]
        assert self.finish(url)["Location"] == "/private/?a=1"
        assert self.client.get("/private/").content == b"private"

    def test_asks_for_a_recent_and_stronger_sign_in(self) -> None:
        self.sign_in()
        url = self.step_up()
        query = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        assert query["max_age"] == "300" and query["acr_values"] == MFA
        assert '"essential":true' in query["claims"]
        self.realm.id_claims = {"acr": "urn:idenplane:acr:webauthn"}
        assert self.finish(url)["Location"] == "/transfer/"
        assert self.client.get("/transfer/").content == b"transferred"
        assert SignInSession.objects.count() == 1  # the new one replaced the old

    def test_a_level_the_server_did_not_reach_is_refused_once(self) -> None:
        self.sign_in()
        response = self.finish(self.step_up())  # still at password level
        assert response.status_code == 403
        assert b"stronger sign-in" in response.content
        assert self.whoami() == "alice"  # the earlier sign-in stays

    def test_an_old_or_undated_sign_in_is_refused(self) -> None:
        for auth_time in (int(time.time()) - 400, None):
            self.realm.id_claims = {"acr": MFA, "auth_time": auth_time}
            assert self.finish(self.step_up()).status_code == 403, auth_time

    def test_a_sign_in_ages(self) -> None:
        self.realm.id_claims = {"acr": MFA}
        self.sign_in()
        assert self.client.get("/transfer/").status_code == 200
        SignInSession.objects.update(auth_time=int(time.time()) - 400)
        assert self.client.get("/transfer/").status_code == 302

    def test_changing_the_url_gains_nothing(self) -> None:
        self.sign_in(next="/transfer/", max_age="999999999")
        assert self.client.get("/transfer/").status_code == 302

    def test_a_local_sign_in_does_not_count(self) -> None:
        user = User.objects.create_user("local")
        self.client.force_login(user, "django.contrib.auth.backends.ModelBackend")
        assert self.client.get("/transfer/").status_code == 302

    def test_async_views(self) -> None:
        assert self.client.get("/async/").status_code == 302
        self.sign_in()
        assert self.client.get("/async/").content == b"recent"


class LogoutTests(RealmTestCase):
    def test_signs_out_here_and_at_idenplane(self) -> None:
        self.sign_in()
        id_token = SignInSession.objects.get().id_token
        assert self.client.get("/auth/logout/").status_code == 405
        response = self.client.post("/auth/logout/")
        url = urlsplit(response["Location"])
        assert url._replace(query="").geturl() == helpers.LOGOUT_URI
        assert parse_qs(url.query) == {
            "client_id": ["shop"],
            "post_logout_redirect_uri": ["http://testserver/"],
            "id_token_hint": [id_token],
        }
        assert self.whoami() == "visitor"
        assert not SignInSession.objects.exists()

    def test_needs_a_csrf_token(self) -> None:
        client = Client(enforce_csrf_checks=True)
        self.sign_in(client)
        assert client.post("/auth/logout/").status_code == 403
        assert self.whoami(client) == "alice"

    def test_a_local_user_stays_local(self) -> None:
        user = User.objects.create_user("local")
        self.client.force_login(user, "django.contrib.auth.backends.ModelBackend")
        assert self.client.post("/auth/logout/")["Location"] == "/"
        assert self.whoami() == "visitor"


class BackchannelLogoutTests(RealmTestCase):
    def test_ends_the_session_it_names(self) -> None:
        other = Client()
        self.sign_in()
        self.realm.id_claims = {"sid": "sid-2"}
        self.sign_in(other)
        response = self.send_logout(self.realm.logout_token())
        assert response.status_code == 200
        assert "no-store" in response["Cache-Control"]
        assert self.whoami() == "visitor"
        assert self.whoami(other) == "alice"
        assert SESSION_KEY not in self.client.session

    def test_without_sid_ends_every_session_of_the_user_only(self) -> None:
        others = [Client(), Client()]
        self.sign_in()
        self.realm.id_claims = {"sid": "sid-2"}
        self.sign_in(others[0])
        self.realm.id_claims = {"sub": "user-2", "sid": "sid-3", "preferred_username": "bob"}
        self.realm.access_claims = {"sub": "user-2"}
        self.sign_in(others[1])
        assert self.send_logout(self.realm.logout_token(sid=None)).status_code == 200
        assert self.whoami() == self.whoami(others[0]) == "visitor"
        assert self.whoami(others[1]) == "bob"

    def test_a_replayed_token_cannot_end_a_later_sign_in(self) -> None:
        self.realm.id_claims = {"iat": int(time.time()) - 20}
        self.sign_in()
        token = self.realm.logout_token(sid=None, iat=int(time.time()) - 10)
        assert self.send_logout(token).status_code == 200
        assert self.whoami() == "visitor"
        self.realm.id_claims = {}
        self.sign_in()
        assert self.send_logout(token).status_code == 200
        assert self.whoami() == "alice"

    def test_works_with_signed_cookie_sessions(self) -> None:
        engine = "django.contrib.sessions.backends.signed_cookies"
        with override_settings(SESSION_ENGINE=engine):
            self.sign_in()
            assert self.whoami() == "alice"
            self.send_logout(self.realm.logout_token())
            assert self.whoami() == "visitor"

    def test_bad_logout_tokens_are_refused(self) -> None:
        self.sign_in()
        now = int(time.time())
        event = helpers.LOGOUT_EVENT
        tokens = {
            "issuer": self.realm.logout_token(iss="https://evil.example"),
            "audience": self.realm.logout_token(aud="another-client"),
            "expired": self.realm.logout_token(iat=now - 600, exp=now - 480),
            "future": self.realm.logout_token(iat=now + 600, exp=now + 720),
            "nonce": self.realm.logout_token(nonce="n"),
            "no events": self.realm.logout_token(events=None),
            "wrong event": self.realm.logout_token(events={"other": {}}),
            "event value": self.realm.logout_token(events={event: "x"}),
            "no user or session": self.realm.logout_token(sub=None, sid=None),
            "no jti": self.realm.logout_token(jti=None),
            "header": self.realm.logout_token(header="JWT"),
            "ID token": SignInSession.objects.get().id_token,
            "not a token": "x",
            "empty": "",
        }
        self.realm.signer = rsa_signer(index=1)
        tokens["another key"] = self.realm.logout_token()
        for name, token in tokens.items():
            assert self.send_logout(token).status_code == 400, name
            assert self.whoami() == "alice", name

    def test_only_post(self) -> None:
        assert self.client.get("/auth/backchannel-logout/").status_code == 405


@override_settings(
    MIDDLEWARE=[
        *settings.MIDDLEWARE,
        "django.contrib.auth.middleware.LoginRequiredMiddleware",
    ]
)
class LoginRequiredMiddlewareTests(RealmTestCase):
    """A site where every view needs a signed-in user unless it says otherwise."""

    def test_a_visitor_signs_in_and_comes_back(self) -> None:
        response = self.client.get("/public/")
        assert response["Location"] == "/auth/login/?next=/public/"
        started = self.client.get(response["Location"])
        assert started["Location"].startswith(helpers.AUTH_URI + "?")
        assert self.finish(started["Location"])["Location"] == "/public/"
        assert self.client.get("/public/").status_code == 200

    def test_a_refused_sign_in_shows_the_error_page(self) -> None:
        assert self.client.get("/auth/callback/", {"state": "unknown"}).status_code == 400

    def test_backchannel_logout_reaches_the_view(self) -> None:
        self.sign_in()
        assert self.send_logout(self.realm.logout_token()).status_code == 200
        assert self.client.get("/public/").status_code == 302

    def test_signing_out_twice_ends_at_the_same_page(self) -> None:
        assert self.client.post("/auth/logout/")["Location"] == "/"


class MiddlewareTests(RealmTestCase):
    def test_costs_visitors_nothing(self) -> None:
        with CaptureQueriesContext(
            connection,
        ) as queries:
            response = self.client.get("/public/")
        assert len(queries) == 0
        assert "Cookie" not in response.get("Vary", "")

    def test_a_changed_password_keeps_the_link(self) -> None:
        # The Django session gets a new key; the sign-in must still end.
        self.sign_in()
        session = self.client.session
        session.cycle_key()
        self.client.cookies["sessionid"] = session.session_key
        assert self.whoami() == "alice"
        self.send_logout(self.realm.logout_token())
        assert self.whoami() == "visitor"

    def test_records_live_as_long_as_the_session(self) -> None:
        self.sign_in()
        SignInSession.objects.update(expires_at="2020-01-01T00:00:00Z")
        assert self.whoami() == "alice"  # in use: extended
        call_command("idenplane_clear_sessions", stdout=StringIO())
        assert self.whoami() == "alice"
        SignInSession.objects.update(expires_at="2020-01-01T00:00:00Z")
        call_command("idenplane_clear_sessions", stdout=StringIO())
        assert self.whoami() == "visitor"

    def test_sign_in_refuses_to_run_without_the_middleware(self) -> None:
        with (
            override_settings(MIDDLEWARE=django_middleware()[:-1]),
            pytest.raises(Exception, match="SignInMiddleware"),
        ):
            self.client.get("/auth/login/")


def django_middleware() -> list[str]:
    from django.conf import settings

    return list(settings.MIDDLEWARE)


class CheckTests(TestCase):
    def ids(self, **settings: Any) -> list[str]:
        with override_settings(**settings):
            return [str(problem.id) for problem in check_settings()]

    def test_the_documented_settings_pass(self) -> None:
        assert self.ids() == []
        call_command("check", stdout=StringIO(), stderr=StringIO())

    def test_there_is_no_missing_migration(self) -> None:
        call_command("makemigrations", "idenplane", check=True, dry_run=True, stdout=StringIO())

    def test_problems_are_reported(self) -> None:
        middleware = django_middleware()
        for expected, settings in {
            "idenplane.E001": {"IDENPLANE": None},
            "idenplane.E002": {"IDENPLANE": settings_with(CLIENTID="x")},
            "idenplane.E003": {"IDENPLANE": settings_with(ISSUER="http://auth.example.com/x")},
            "idenplane.E004": {"MIDDLEWARE": middleware[:-1]},
            "idenplane.E005": {"MIDDLEWARE": middleware[::-1]},
            "idenplane.E006": {
                "AUTHENTICATION_BACKENDS": ["django.contrib.auth.backends.ModelBackend"]
            },
            "idenplane.E007": {"SESSION_COOKIE_SAMESITE": "Strict"},
            "idenplane.E008": {"IDENPLANE": settings_with(ROLE_PERMISSIONS={"a": "auth.x"})},
            "idenplane.E009": {"IDENPLANE": settings_with(STAFF_ROLES="admin")},
        }.items():
            assert self.ids(**settings) == [expected]
