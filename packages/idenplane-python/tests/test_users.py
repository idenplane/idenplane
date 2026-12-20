"""Tests for :mod:`idenplane.users`."""

from __future__ import annotations

from typing import ClassVar

import pytest
import responses
from responses import matchers

from idenplane import Client, Config, IdenplaneError, ListUsersOptions, UserAttribute
from idenplane.exceptions import AuthError, NotFoundError, RateLimitError, ServerError

BASE = "https://auth.example.com"
REALM = "test-realm"
USERS_URL = f"{BASE}/admin/realms/{REALM}/users"


def _client(*, token: str | None = "admin-tok") -> Client:
    return Client(Config(base_url=BASE, realm=REALM, admin_token=token))


class TestCreate:
    @responses.activate
    def test_returns_body_when_full_record_in_post(self) -> None:
        responses.add(
            responses.POST,
            USERS_URL,
            json={"id": "u-1", "username": "alice", "enabled": True},
            status=201,
        )

        with _client() as client:
            user = client.users.create({"username": "alice", "enabled": True})

        assert user["id"] == "u-1"
        assert user["username"] == "alice"

    @responses.activate
    def test_follows_location_header(self) -> None:
        location = f"{USERS_URL}/u-loc"
        responses.add(
            responses.POST,
            USERS_URL,
            status=201,
            headers={"Location": location},
        )
        responses.add(
            responses.GET,
            f"{USERS_URL}/u-loc",
            json={"id": "u-loc", "username": "bob", "enabled": True},
            status=200,
        )

        with _client() as client:
            user = client.users.create({"username": "bob", "enabled": True})

        assert user["id"] == "u-loc"
        assert user["username"] == "bob"
        assert len(responses.calls) == 2

    @responses.activate
    def test_sets_authorization_header(self) -> None:
        responses.add(
            responses.POST,
            USERS_URL,
            json={"id": "u-1", "username": "alice"},
            status=201,
            match=[matchers.header_matcher({"Authorization": "Bearer admin-tok"})],
        )

        with _client() as client:
            client.users.create({"username": "alice"})
        assert len(responses.calls) == 1

    @responses.activate
    def test_admin_api_key_uses_its_header_in_preference_to_bearer(self) -> None:
        responses.add(
            responses.POST,
            USERS_URL,
            json={"id": "u-1", "username": "alice"},
            status=201,
            match=[matchers.header_matcher({"x-admin-api-key": "iak_example"})],
        )

        with Client(Config(base_url=BASE, realm=REALM, admin_token="admin-jwt", admin_api_key="iak_example")) as client:
            client.users.create({"username": "alice"})

        assert "Authorization" not in responses.calls[0].request.headers

    @responses.activate
    def test_does_not_forward_the_admin_api_key_on_redirect(self) -> None:
        responses.add(responses.POST, USERS_URL, status=307, headers={"Location": "https://other.example/users"})
        with Client(Config(base_url=BASE, realm=REALM, admin_api_key="iak_example")) as client:
            with pytest.raises(IdenplaneError, match="HTTP 307"):
                client.users.create({"username": "alice"})
        assert len(responses.calls) == 1

    @responses.activate
    def test_omits_authorization_when_no_token(self) -> None:
        responses.add(
            responses.POST,
            USERS_URL,
            json={"id": "u-1", "username": "alice"},
            status=201,
        )

        with _client(token=None) as client:
            client.users.create({"username": "alice"})

        sent_headers = responses.calls[0].request.headers
        assert "Authorization" not in sent_headers

    def test_missing_username_raises(self) -> None:
        with _client() as client, pytest.raises(ValueError, match="username"):
            client.users.create({})  # type: ignore[typeddict-item]

    @responses.activate
    def test_rejects_inline_attributes_before_post(self) -> None:
        with _client() as client, pytest.raises(ValueError, match="set_attributes"):
            client.users.create(
                {"username": "alice", "attributes": {"team": ["Support"]}}  # type: ignore[typeddict-unknown-key]
            )
        assert len(responses.calls) == 0

    @responses.activate
    def test_no_id_anywhere_raises_loudly(self) -> None:
        """Defends against the "silent partial-data" bug fixed in Go SDK."""
        responses.add(responses.POST, USERS_URL, status=201, body="")

        with _client() as client, pytest.raises(IdenplaneError, match="Location header or id"):
            client.users.create({"username": "alice"})

    @responses.activate
    def test_500_raises_server_error(self) -> None:
        responses.add(responses.POST, USERS_URL, status=500, body="boom")
        with _client() as client, pytest.raises(ServerError):
            client.users.create({"username": "alice"})

    @pytest.mark.parametrize(
        ("status", "payload", "error_type", "detail"),
        [
            (403, {"message": "Set up a second factor"}, AuthError, "Set up a second factor"),
            (
                400,
                {"message": ["Invalid email", "Username is too short"]},
                IdenplaneError,
                "Invalid email, Username is too short",
            ),
            (
                403,
                {"error": "access_denied", "error_description": ["Second factor required"]},
                AuthError,
                "access_denied, Second factor required",
            ),
        ],
    )
    @responses.activate
    def test_http_error_includes_server_detail(
        self, status: int, payload: dict[str, object], error_type: type[IdenplaneError], detail: str
    ) -> None:
        responses.add(responses.POST, USERS_URL, status=status, json=payload)

        with _client() as client, pytest.raises(error_type) as exc_info:
            client.users.create({"username": "alice"})

        assert str(exc_info.value) == f"HTTP {status} from POST {USERS_URL}: {detail}"
        assert exc_info.value.status_code == status

    @responses.activate
    def test_http_error_truncates_server_detail_and_keeps_body(self) -> None:
        detail = "x" * 500
        responses.add(responses.POST, USERS_URL, status=400, json={"message": detail})

        with _client() as client, pytest.raises(IdenplaneError) as exc_info:
            client.users.create({"username": "alice"})

        assert str(exc_info.value) == f"HTTP 400 from POST {USERS_URL}: {detail[:297]}..."
        assert exc_info.value.body is not None and detail in exc_info.value.body


class TestGet:
    @responses.activate
    def test_happy_path(self) -> None:
        responses.add(
            responses.GET,
            f"{USERS_URL}/u-1",
            json={
                "id": "u-1",
                "username": "alice",
                "email": "a@example.com",
                "firstName": "Alice",
                "enabled": True,
                "emailVerified": True,
                "createdAt": "2026-05-22T08:30:00.000Z",
                "updatedAt": "2026-05-22T08:30:00.000Z",
            },
            status=200,
        )

        with _client() as client:
            user = client.users.get("u-1")

        assert user["id"] == "u-1"
        assert user["firstName"] == "Alice"
        assert user["emailVerified"] is True
        assert user["createdAt"] == "2026-05-22T08:30:00.000Z"
        assert user["updatedAt"] == "2026-05-22T08:30:00.000Z"

    @responses.activate
    def test_404_raises_not_found(self) -> None:
        responses.add(responses.GET, f"{USERS_URL}/missing", status=404, body="nope")
        with _client() as client, pytest.raises(NotFoundError) as exc_info:
            client.users.get("missing")
        assert exc_info.value.status_code == 404

    @responses.activate
    def test_401_raises_auth_error(self) -> None:
        responses.add(responses.GET, f"{USERS_URL}/u-1", status=401)
        with _client() as client, pytest.raises(AuthError):
            client.users.get("u-1")

    @responses.activate
    def test_403_also_raises_auth_error(self) -> None:
        responses.add(responses.GET, f"{USERS_URL}/u-1", status=403)
        with _client() as client, pytest.raises(AuthError):
            client.users.get("u-1")

    @responses.activate
    def test_url_encodes_user_id(self) -> None:
        responses.add(
            responses.GET,
            f"{USERS_URL}/foo%2Fbar",
            json={"id": "foo/bar", "username": "x"},
            status=200,
        )
        with _client() as client:
            user = client.users.get("foo/bar")
        assert user["id"] == "foo/bar"

    def test_empty_user_id_raises(self) -> None:
        with _client() as client, pytest.raises(ValueError, match="user_id"):
            client.users.get("")

    @responses.activate
    def test_sends_authorization_header(self) -> None:
        responses.add(
            responses.GET,
            f"{USERS_URL}/u-1",
            json={"id": "u-1"},
            status=200,
            match=[matchers.header_matcher({"Authorization": "Bearer admin-tok"})],
        )
        with _client() as client:
            client.users.get("u-1")
        assert len(responses.calls) == 1


class TestList:
    @staticmethod
    def _page(users: list[dict[str, object]], total: int) -> dict[str, object]:
        """The admin API's users list body."""
        return {"users": users, "total": total}

    @responses.activate
    def test_returns_total_and_users(self) -> None:
        responses.add(
            responses.GET,
            USERS_URL,
            json=self._page(
                [
                    {"id": "u-1", "username": "a"},
                    {"id": "u-2", "username": "b"},
                ],
                37,
            ),
            status=200,
        )

        with _client() as client:
            result = client.users.list()

        # total is the server's count across all pages, not len(users).
        assert result["total"] == 37
        assert len(result["users"]) == 2
        assert result["users"][0]["id"] == "u-1"

    @responses.activate
    def test_empty_list(self) -> None:
        responses.add(responses.GET, USERS_URL, json=self._page([], 0), status=200)
        with _client() as client:
            result = client.users.list()
        assert result["total"] == 0
        assert result["users"] == []

    @responses.activate
    def test_sends_pagination_as_first_max(self) -> None:
        """page/limit go out as first/max: the server refuses page/limit."""
        responses.add(
            responses.GET,
            USERS_URL,
            json=self._page([], 0),
            status=200,
            match=[matchers.query_param_matcher({"first": "50", "max": "25"})],
        )
        with _client() as client:
            client.users.list(ListUsersOptions(page=3, limit=25))
        assert len(responses.calls) == 1

    @responses.activate
    def test_default_pagination_is_the_first_twenty(self) -> None:
        responses.add(
            responses.GET,
            USERS_URL,
            json=self._page([], 0),
            status=200,
            match=[matchers.query_param_matcher({"first": "0", "max": "20"})],
        )
        with _client() as client:
            client.users.list(ListUsersOptions())
        assert len(responses.calls) == 1

    @responses.activate
    def test_out_of_range_page_and_limit_fall_back_to_defaults(self) -> None:
        responses.add(
            responses.GET,
            USERS_URL,
            json=self._page([], 0),
            status=200,
            match=[matchers.query_param_matcher({"first": "0", "max": "20"})],
        )
        with _client() as client:
            client.users.list(ListUsersOptions(page=0, limit=0))
        assert len(responses.calls) == 1

    @responses.activate
    def test_sends_filter_params(self) -> None:
        responses.add(
            responses.GET,
            USERS_URL,
            json=self._page([], 0),
            status=200,
            match=[
                matchers.query_param_matcher(
                    {
                        "first": "0",
                        "max": "20",
                        "username": "alice",
                        "email": "a@e.com",
                        "firstName": "Alice",
                        "lastName": "Smith",
                        "search": "ali",
                    }
                )
            ],
        )
        with _client() as client:
            client.users.list(
                ListUsersOptions(
                    username="alice",
                    email="a@e.com",
                    first_name="Alice",
                    last_name="Smith",
                    search="ali",
                )
            )

    def test_has_no_enabled_filter(self) -> None:
        """The users list has no enabled filter (the server refused it)."""
        with pytest.raises(TypeError):
            ListUsersOptions(enabled=True)  # type: ignore[call-arg]

    @responses.activate
    def test_iso_timestamps_round_trip(self) -> None:
        """User contract: createdAt/updatedAt are ISO 8601 strings.

        Locks the wire contract: Prisma serializes DateTime → ISO strings,
        not Unix-epoch integers.
        """
        responses.add(
            responses.GET,
            USERS_URL,
            json=self._page(
                [
                    {
                        "id": "u-1",
                        "username": "alice",
                        "email": "a@example.com",
                        "firstName": "Alice",
                        "lastName": "A",
                        "enabled": True,
                        "emailVerified": True,
                        "createdAt": "2026-05-22T08:30:00.000Z",
                        "updatedAt": "2026-05-22T09:00:00.000Z",
                    }
                ],
                1,
            ),
            status=200,
        )
        with _client() as client:
            result = client.users.list()

        assert result["total"] == 1
        user = result["users"][0]
        assert user["createdAt"] == "2026-05-22T08:30:00.000Z"
        assert user["updatedAt"] == "2026-05-22T09:00:00.000Z"
        # Old keys must be absent (would silently flow through if Backend changed).
        assert "createdTimestamp" not in user
        assert "updatedTimestamp" not in user

    @pytest.mark.parametrize(
        "body",
        [[{"id": "u-1"}], {"oops": True}, {"users": [], "total": "3"}],
    )
    @responses.activate
    def test_unexpected_shape_raises(self, body: object) -> None:
        responses.add(responses.GET, USERS_URL, json=body, status=200)
        with _client() as client, pytest.raises(IdenplaneError, match="users, total"):
            client.users.list()


class TestUpdate:
    @responses.activate
    def test_rejects_even_empty_inline_attributes_before_put(self) -> None:
        with _client() as client, pytest.raises(ValueError, match="set_attributes"):
            client.users.update("u-1", {"attributes": {}})  # type: ignore[typeddict-unknown-key]
        assert len(responses.calls) == 0

    @responses.activate
    def test_happy_path_returns_updated_user(self) -> None:
        responses.add(responses.PUT, f"{USERS_URL}/u-1", status=204)
        responses.add(
            responses.GET,
            f"{USERS_URL}/u-1",
            json={"id": "u-1", "email": "new@example.com", "enabled": True},
            status=200,
        )

        with _client() as client:
            user = client.users.update("u-1", {"email": "new@example.com"})

        assert user["email"] == "new@example.com"

    @responses.activate
    def test_update_sends_authorization_header(self) -> None:
        responses.add(
            responses.PUT,
            f"{USERS_URL}/u-1",
            status=204,
            match=[matchers.header_matcher({"Authorization": "Bearer admin-tok"})],
        )
        responses.add(responses.GET, f"{USERS_URL}/u-1", json={"id": "u-1"}, status=200)

        with _client() as client:
            client.users.update("u-1", {"enabled": False})

    @responses.activate
    def test_404_raises_not_found(self) -> None:
        responses.add(responses.PUT, f"{USERS_URL}/missing", status=404)
        with _client() as client, pytest.raises(NotFoundError):
            client.users.update("missing", {"enabled": False})


class TestUserAttributes:
    url = f"{USERS_URL}/u-1/attributes"
    team: ClassVar[UserAttribute] = {
        "attributeId": "attr-1",
        "name": "team",
        "displayName": "Team",
        "type": "text",
        "value": "Support",
    }

    @responses.activate
    def test_get_encodes_user_id_and_returns_metadata(self) -> None:
        responses.add(
            responses.GET,
            f"{USERS_URL}/foo%2Fbar/attributes",
            json=[self.team],
            match=[matchers.header_matcher({"Authorization": "Bearer admin-tok"})],
        )
        with _client() as client:
            assert client.users.get_attributes("foo/bar") == [self.team]

    @responses.activate
    def test_get_when_no_values_have_been_set(self) -> None:
        responses.add(responses.GET, self.url, json=[])
        with _client() as client:
            assert client.users.get_attributes("u-1") == []

    @responses.activate
    def test_set_sends_string_values_and_returns_the_full_put_response(self) -> None:
        level: UserAttribute = {
            "attributeId": "attr-2",
            "name": "level",
            "displayName": "Job level",
            "type": "number",
            "value": "7",
        }
        responses.add(
            responses.PUT,
            self.url,
            json=[self.team, level],
            match=[
                matchers.json_params_matcher({"attributes": {"level": "7"}}),
                matchers.header_matcher({"Authorization": "Bearer admin-tok"}),
            ],
        )
        with _client() as client:
            assert client.users.set_attributes("u-1", {"level": "7"}) == [self.team, level]
        assert len(responses.calls) == 1

    @responses.activate
    def test_set_rejects_list_values_before_put(self) -> None:
        with _client() as client, pytest.raises(TypeError, match="string values"):
            client.users.set_attributes("u-1", {"team": ["Support"]})  # type: ignore[dict-item]
        assert len(responses.calls) == 0

    def test_empty_user_id_raises(self) -> None:
        with _client() as client:
            with pytest.raises(ValueError, match="user_id"):
                client.users.get_attributes("")
            with pytest.raises(ValueError, match="user_id"):
                client.users.set_attributes("", {"team": "Support"})

    @responses.activate
    def test_get_unknown_user(self) -> None:
        responses.add(responses.GET, self.url, status=404, json={"message": "User not found"})
        with _client() as client, pytest.raises(NotFoundError, match="User not found"):
            client.users.get_attributes("u-1")

    @responses.activate
    def test_set_unknown_attribute_preserves_server_error(self) -> None:
        detail = "Unknown attribute 'team' for this realm"
        responses.add(responses.PUT, self.url, status=400, json={"message": detail})
        with _client() as client, pytest.raises(IdenplaneError, match=detail) as exc_info:
            client.users.set_attributes("u-1", {"team": "Support"})
        assert exc_info.value.status_code == 400

    @pytest.mark.parametrize("body", ["invalid JSON", '{"team":"Support"}', '[{"name":"team"}]'])
    @responses.activate
    def test_malformed_response_raises(self, body: str) -> None:
        responses.add(responses.GET, self.url, body=body)
        with _client() as client, pytest.raises(IdenplaneError, match="user attributes") as exc_info:
            client.users.get_attributes("u-1")
        assert exc_info.value.body == body


class TestDelete:
    @responses.activate
    def test_happy_path(self) -> None:
        responses.add(responses.DELETE, f"{USERS_URL}/u-1", status=204)
        with _client() as client:
            client.users.delete("u-1")
        assert len(responses.calls) == 1

    @responses.activate
    def test_404_raises(self) -> None:
        responses.add(responses.DELETE, f"{USERS_URL}/missing", status=404)
        with _client() as client, pytest.raises(NotFoundError):
            client.users.delete("missing")

    @responses.activate
    def test_sends_authorization_header(self) -> None:
        responses.add(
            responses.DELETE,
            f"{USERS_URL}/u-1",
            status=204,
            match=[matchers.header_matcher({"Authorization": "Bearer admin-tok"})],
        )
        with _client() as client:
            client.users.delete("u-1")


class TestResetPassword:
    @responses.activate
    def test_happy_path(self) -> None:
        responses.add(
            responses.PUT,
            f"{USERS_URL}/u-1/reset-password",
            status=204,
            match=[
                matchers.json_params_matcher({"password": "example-password", "temporary": False})
            ],
        )

        with _client() as client:
            client.users.reset_password("u-1", "example-password")
        assert len(responses.calls) == 1

    @responses.activate
    def test_temporary_flag(self) -> None:
        responses.add(
            responses.PUT,
            f"{USERS_URL}/u-1/reset-password",
            status=204,
            match=[
                matchers.json_params_matcher({"password": "example-password", "temporary": True})
            ],
        )
        with _client() as client:
            client.users.reset_password("u-1", "example-password", temporary=True)

    def test_empty_password_raises(self) -> None:
        with _client() as client, pytest.raises(ValueError, match="password"):
            client.users.reset_password("u-1", "")

    @responses.activate
    def test_429_raises_rate_limit(self) -> None:
        responses.add(
            responses.PUT,
            f"{USERS_URL}/u-1/reset-password",
            status=429,
            body="slow down",
        )
        with _client() as client, pytest.raises(RateLimitError):
            client.users.reset_password("u-1", "S3cret!")
