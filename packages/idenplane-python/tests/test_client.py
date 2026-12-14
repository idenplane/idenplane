"""Tests for :mod:`idenplane.client`."""

from __future__ import annotations

import os
from unittest import mock

import pytest

from idenplane import Client, Config, __version__


class TestConfig:
    def test_defaults(self) -> None:
        cfg = Config(base_url="https://auth.example.com", realm="r1")
        assert cfg.base_url == "https://auth.example.com"
        assert cfg.realm == "r1"
        assert cfg.admin_token is None
        assert cfg.timeout_seconds == 30.0
        assert cfg.user_agent == f"idenplane-python/{__version__}"

    def test_is_frozen(self) -> None:
        cfg = Config(base_url="https://a", realm="r")
        with pytest.raises((AttributeError, Exception)):
            cfg.realm = "r2"  # type: ignore[misc]

    def test_requires_base_url(self) -> None:
        with pytest.raises(ValueError, match="base_url"):
            Config(base_url="", realm="r")

    def test_requires_realm(self) -> None:
        with pytest.raises(ValueError, match="realm"):
            Config(base_url="https://a", realm="")

    def test_requires_positive_timeout(self) -> None:
        with pytest.raises(ValueError, match="timeout"):
            Config(base_url="https://a", realm="r", timeout_seconds=0)

    def test_allows_http_for_localhost(self) -> None:
        cfg = Config(base_url="http://localhost:3000", realm="r")
        assert cfg.base_url == "http://localhost:3000"

    def test_allows_http_for_loopback_ip(self) -> None:
        cfg = Config(base_url="http://127.0.0.1:3000", realm="r")
        assert cfg.base_url == "http://127.0.0.1:3000"

    def test_rejects_http_for_non_loopback_host(self) -> None:
        with pytest.raises(ValueError, match="insecure"):
            Config(base_url="http://auth.example.com", realm="r")

    def test_allows_http_for_non_loopback_host_with_opt_out(self) -> None:
        cfg = Config(base_url="http://auth.example.com", realm="r", allow_insecure_http=True)
        assert cfg.base_url == "http://auth.example.com"

    def test_rejects_non_http_scheme(self) -> None:
        with pytest.raises(ValueError, match="https"):
            Config(base_url="ftp://auth.example.com", realm="r")

    def test_base_url_normalized_strips_trailing_slash(self) -> None:
        cfg = Config(base_url="https://auth.example.com/", realm="r")
        assert cfg.base_url_normalized() == "https://auth.example.com"

    def test_base_url_normalized_strips_multiple_slashes(self) -> None:
        cfg = Config(base_url="https://auth.example.com///", realm="r")
        assert cfg.base_url_normalized() == "https://auth.example.com"

    def test_from_env_reads_admin_credentials(self) -> None:
        env = {
            "IDENPLANE_BASE_URL": "https://env.example.com",
            "IDENPLANE_REALM": "env-realm",
            "IDENPLANE_ADMIN_TOKEN": "env-tok",
            "IDENPLANE_ADMIN_API_KEY": " iak_example ",
        }
        with mock.patch.dict(os.environ, env, clear=True):
            cfg = Config.from_env()
        assert cfg.base_url == "https://env.example.com"
        assert cfg.realm == "env-realm"
        assert cfg.admin_token == "env-tok"
        assert cfg.admin_api_key == "iak_example"

    def test_from_env_admin_token_optional(self) -> None:
        env = {
            "IDENPLANE_BASE_URL": "https://env.example.com",
            "IDENPLANE_REALM": "env-realm",
        }
        with mock.patch.dict(os.environ, env, clear=True):
            cfg = Config.from_env()
        assert cfg.admin_token is None

    def test_from_env_missing_base_url_raises(self) -> None:
        env = {"IDENPLANE_REALM": "r"}
        with (
            mock.patch.dict(os.environ, env, clear=True),
            pytest.raises(ValueError, match="IDENPLANE_BASE_URL"),
        ):
            Config.from_env()

    def test_from_env_missing_realm_raises(self) -> None:
        env = {"IDENPLANE_BASE_URL": "https://a"}
        with (
            mock.patch.dict(os.environ, env, clear=True),
            pytest.raises(ValueError, match="IDENPLANE_REALM"),
        ):
            Config.from_env()


class TestClient:
    def test_auth_header_returns_bearer_when_token_set(self) -> None:
        with Client(Config(base_url="https://a", realm="r", admin_token="abc")) as client:
            assert client.auth_header() == "Bearer abc"

    def test_auth_header_empty_when_no_token(self) -> None:
        with Client(Config(base_url="https://a", realm="r")) as client:
            assert client.auth_header() == ""

    def test_users_property_is_lazy_and_cached(self) -> None:
        with Client(Config(base_url="https://a", realm="r")) as client:
            first = client.users
            second = client.users
            assert first is second

    def test_discovery_property_is_lazy_and_cached(self) -> None:
        with Client(Config(base_url="https://a", realm="r")) as client:
            first = client.discovery
            second = client.discovery
            assert first is second

    def test_roles_property_is_lazy_and_cached(self) -> None:
        with Client(Config(base_url="https://a", realm="r")) as client:
            first = client.roles
            second = client.roles
            assert first is second

    def test_groups_property_is_lazy_and_cached(self) -> None:
        with Client(Config(base_url="https://a", realm="r")) as client:
            first = client.groups
            second = client.groups
            assert first is second

    def test_close_is_idempotent(self) -> None:
        client = Client(Config(base_url="https://a", realm="r"))
        client.close()
        client.close()  # must not raise

    def test_context_manager_closes_session(self) -> None:
        with Client(Config(base_url="https://a", realm="r")) as client:
            assert client.session is not None
        assert client._closed is True

    def test_default_headers_includes_user_agent_and_accept(self) -> None:
        with Client(Config(base_url="https://a", realm="r")) as client:
            headers = client.default_headers()
            assert headers["Accept"] == "application/json"
            assert headers["User-Agent"] == f"idenplane-python/{__version__}"

    def test_default_headers_merges_extra_headers(self) -> None:
        cfg = Config(
            base_url="https://a",
            realm="r",
            extra_headers={"X-Trace": "abc"},
        )
        with Client(cfg) as client:
            headers = client.default_headers()
            assert headers["X-Trace"] == "abc"
            assert headers["Accept"] == "application/json"


def test_version_is_the_installed_package_version() -> None:
    from importlib.metadata import version

    assert __version__ == version("idenplane")
