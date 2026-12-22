"""Run with IDENPLANE_URL and IDENPLANE_ADMIN_TOKEN set and `python -m pytest -m live`."""

import base64
import hashlib
import os
import secrets
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html.parser import HTMLParser
from typing import Annotated, Any
from unittest.mock import patch
from urllib.parse import parse_qs, urljoin, urlsplit
from uuid import uuid4

import pytest
import requests

from idenplane import (
    AccessTokenClaims,
    AuthorizationError,
    Client,
    Config,
    CreateUserRequest,
    Group,
    ListUsersOptions,
    NotFoundError,
    OpenIDConfiguration,
    Role,
    TokenExpiredError,
    TokenVerificationError,
    TokenVerifier,
    UpdateUserRequest,
    User,
    UserAttribute,
)
from idenplane.verify import issuer_url

pytestmark = pytest.mark.live

CALLBACK = "https://app.example.test/callback"
TIMEOUT = 15


@pytest.fixture(scope="session")
def live_url() -> str:
    url = os.getenv("IDENPLANE_URL", "").strip().rstrip("/")
    if not url:
        pytest.skip("Set IDENPLANE_URL to run against a live server")
    try:
        health = requests.get(f"{url}/health", timeout=3, allow_redirects=False)
    except requests.RequestException as exc:
        pytest.skip(f"Cannot reach Idenplane at {url}: {exc}")
    if health.status_code != 200:
        pytest.skip(f"{url}/health returned {health.status_code}")
    return url


def _admin(
    sdk: Client, method: str, path: str, body: dict[str, Any] | None = None
) -> requests.Response:
    """Only for endpoints without a Python service, relative to /admin/realms."""
    assert sdk.config.admin_api_key, "Set IDENPLANE_ADMIN_TOKEN to the server's admin API key"
    response = sdk.session.request(
        method,
        f"{sdk.config.base_url}/admin/realms{path}",
        headers={"x-admin-api-key": sdk.config.admin_api_key},
        json=body,
        timeout=TIMEOUT,
        allow_redirects=False,
    )
    assert 200 <= response.status_code < 300, (method, path, response.status_code, response.text)
    return response


@dataclass
class Realm:
    sdk: Client
    name: str
    id: str
    issuer: str

    def admin(
        self, method: str, path: str, body: dict[str, Any] | None = None
    ) -> requests.Response:
        return _admin(self.sdk, method, f"/{self.name}{path}", body)


@pytest.fixture
def realm(live_url: str) -> Iterator[Realm]:
    name = f"py-sdk-{uuid4().hex}"
    key = os.getenv("IDENPLANE_ADMIN_TOKEN", "dev-admin-key")
    with Client(Config(base_url=live_url, realm=name, admin_api_key=key)) as sdk:
        created = _admin(sdk, "POST", "", {"name": name, "accessTokenLifespan": 60})
        try:
            data = created.json()
            assert data["name"] == name
            assert isinstance(data["id"], str) and data["id"]
            yield Realm(sdk, name, data["id"], issuer_url(live_url, name))
        finally:
            _admin(sdk, "DELETE", f"/{name}")


def _assert_record(record: Mapping[str, Any], **expected: Any) -> None:
    # User, Group and Role are TypedDicts. Check the wire types as well as the values.
    assert isinstance(record, dict)
    assert isinstance(record["id"], str) and record["id"]
    for key, value in expected.items():
        assert isinstance(record[key], type(value)), key
        assert record[key] == value, key
    for key in ("createdAt", "updatedAt"):
        stamp = record[key]
        assert isinstance(stamp, str)
        assert datetime.fromisoformat(stamp.replace("Z", "+00:00")).tzinfo is not None


def _create_and_update_user(realm: Realm) -> User:
    users = realm.sdk.users
    details: CreateUserRequest = {
        "username": f"reader-{realm.name}",
        "email": f"reader-{realm.name}@example.com",
        "firstName": "Ada",
        "lastName": "Reader",
        "enabled": True,
        "emailVerified": False,
    }
    user = users.create(details)
    _assert_record(user, **details)
    uid = user["id"]
    _assert_record(users.get(uid), id=uid, **details)

    # A second match for the unfiltered page makes both search and max observable.
    users.create({"username": f"other-{realm.name}"})
    page = users.list(ListUsersOptions(limit=1))
    assert page["total"] == 2 and len(page["users"]) == 1
    found = users.list(ListUsersOptions(search=details["username"], limit=1))
    assert found["total"] == 1 and len(found["users"]) == 1
    _assert_record(found["users"][0], id=uid, **details)
    assert users.list(ListUsersOptions(first_name="Ada", page=2, limit=1)) == {
        "total": 1,
        "users": [],
    }

    changes: UpdateUserRequest = {"lastName": "Writer", "emailVerified": True}
    updated = users.update(uid, changes)
    _assert_record(updated, id=uid, **{**details, **changes})
    return updated


def _create_and_update_group(realm: Realm) -> Group:
    groups = realm.sdk.groups
    parent = groups.create({"name": f"parent-{realm.name}"})
    assert parent.get("parentId") is None
    name = f"team-{realm.name}"
    group = groups.create({"name": name, "description": "Team", "parentId": parent["id"]})
    expected = {"name": name, "description": "Team", "parentId": parent["id"], "realmId": realm.id}
    _assert_record(group, **expected)
    gid = group["id"]
    _assert_record(groups.get(gid), id=gid, **expected)
    listed = groups.list()
    assert isinstance(listed, list)
    [match] = [entry for entry in listed if entry["id"] == gid]
    _assert_record(match, id=gid, **expected)
    updated = groups.update(gid, {"description": "Support"})
    _assert_record(updated, id=gid, **{**expected, "description": "Support"})
    return updated


def _create_and_update_role(realm: Realm) -> Role:
    roles = realm.sdk.roles
    name = f"reader-{realm.name}"
    role = roles.create({"name": name, "description": "Read reports"})
    _assert_record(role, realmId=realm.id, name=name, description="Read reports")
    assert role.get("clientId") is None
    rid = role["id"]
    _assert_record(roles.get(name), id=rid, realmId=realm.id, name=name, description="Read reports")
    renamed = f"auditor-{realm.name}"
    updated = roles.update(name, {"name": renamed})
    _assert_record(updated, id=rid, realmId=realm.id, name=renamed, description="Read reports")
    listed = roles.list()
    assert isinstance(listed, list)
    [match] = [entry for entry in listed if entry["id"] == rid]
    _assert_record(match, id=rid, realmId=realm.id, name=renamed, description="Read reports")
    return updated


def test_admin_crud_and_membership(realm: Realm) -> None:
    sdk = realm.sdk
    user = _create_and_update_user(realm)
    group = _create_and_update_group(realm)
    role = _create_and_update_role(realm)

    # Membership and role mappings have no Python service. Read both back after writing.
    user_path = f"/users/{user['id']}"
    realm.admin("PUT", f"{user_path}/groups/{group['id']}")
    [membership] = realm.admin("GET", f"{user_path}/groups").json()
    _assert_record(membership, id=group["id"], name=group["name"], description="Support")
    mapping = f"{user_path}/role-mappings/realm"
    realm.admin("POST", mapping, {"roleNames": [role["name"]]})
    assert role["id"] in {entry["id"] for entry in realm.admin("GET", mapping).json()}

    sdk.users.delete(user["id"])
    with pytest.raises(NotFoundError):
        sdk.users.get(user["id"])
    sdk.groups.delete(group["id"])
    with pytest.raises(NotFoundError):
        sdk.groups.get(group["id"])
    sdk.roles.delete(role["name"])
    with pytest.raises(NotFoundError):
        sdk.roles.get(role["name"])


def test_user_attributes(realm: Realm) -> None:
    users = realm.sdk.users
    uid = users.create({"username": f"member-{realm.name}"})["id"]
    team = realm.admin(
        "POST", "/custom-attributes", {"name": "team", "displayName": "Team", "sortOrder": 0}
    ).json()
    level = realm.admin(
        "POST",
        "/custom-attributes",
        {"name": "level", "displayName": "Job level", "type": "number", "sortOrder": 1},
    ).json()
    expected: list[UserAttribute] = [
        {
            "attributeId": team["id"],
            "name": "team",
            "displayName": "Team",
            "type": "text",
            "value": "Support",
        },
        {
            "attributeId": level["id"],
            "name": "level",
            "displayName": "Job level",
            "type": "number",
            "value": "7",
        },
    ]
    assert users.set_attributes(uid, {"level": "7", "team": "Support"}) == expected
    assert users.get_attributes(uid) == expected

    # A partial PUT returns all stored values, including the unchanged job level.
    expected[0]["value"] = "Engineering"
    assert users.set_attributes(uid, {"team": "Engineering"}) == expected
    assert users.get_attributes(uid) == expected


@dataclass
class OAuthClient:
    realm: Realm
    discovery: OpenIDConfiguration
    client_id: str
    service_account_id: str
    secret: str = field(repr=False)

    def tokens(self, grant_type: str, **params: str) -> dict[str, Any]:
        response = self.realm.sdk.session.post(
            self.discovery["token_endpoint"],
            data={
                "grant_type": grant_type,
                "client_id": self.client_id,
                "client_secret": self.secret,
                **params,
            },
            timeout=TIMEOUT,
            allow_redirects=False,
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert isinstance(data, dict)
        assert isinstance(data["access_token"], str) and data["access_token"]
        assert data["token_type"] == "Bearer"
        assert data["expires_in"] == 60
        return data


@pytest.fixture
def oauth(realm: Realm) -> OAuthClient:
    doc = realm.sdk.discovery.get()
    assert isinstance(doc, dict)
    assert doc["issuer"] == realm.issuer
    protocol = f"{realm.issuer}/protocol/openid-connect"
    assert doc["authorization_endpoint"] == f"{protocol}/auth"
    assert doc["token_endpoint"] == f"{protocol}/token"
    assert doc["jwks_uri"] == f"{protocol}/certs"
    assert doc["introspection_endpoint"] == f"{protocol}/token/introspect"
    assert doc["revocation_endpoint"] == f"{protocol}/revoke"
    assert {"authorization_code", "client_credentials"} <= set(doc["grant_types_supported"])

    client_id = f"app-{realm.name}"
    created = realm.admin(
        "POST",
        "/clients",
        {
            "clientId": client_id,
            "clientType": "CONFIDENTIAL",
            "grantTypes": ["client_credentials", "authorization_code", "refresh_token"],
            "redirectUris": [CALLBACK],
        },
    ).json()
    assert created["clientId"] == client_id
    assert isinstance(created["clientSecret"], str) and created["clientSecret"]
    assert isinstance(created["serviceAccountUserId"], str) and created["serviceAccountUserId"]
    return OAuthClient(
        realm, doc, client_id, created["serviceAccountUserId"], created["clientSecret"]
    )


@pytest.fixture
def verifier(oauth: OAuthClient) -> TokenVerifier:
    return TokenVerifier(
        oauth.realm.issuer, audience=oauth.client_id, leeway=0, session=oauth.realm.sdk.session
    )


@pytest.fixture
def service_token(oauth: OAuthClient) -> str:
    tokens = oauth.tokens("client_credentials", scope="openid profile")
    assert set(tokens["scope"].split()) == {"openid", "profile"}
    token = tokens["access_token"]
    assert isinstance(token, str)
    return token


def test_client_credentials(
    oauth: OAuthClient, verifier: TokenVerifier, service_token: str
) -> None:
    claims = verifier.verify(service_token)
    assert isinstance(claims, AccessTokenClaims)
    assert claims.issuer == oauth.realm.issuer
    assert claims.subject == oauth.service_account_id
    assert claims.preferred_username == f"service-account-{oauth.client_id}"
    assert claims.audience == [oauth.client_id]
    assert claims.authorized_party == oauth.client_id
    assert claims["typ"] == "Bearer"
    assert claims.expires_at is not None and claims.expires_at > claims["iat"]
    assert set(claims.scopes) == {"openid", "profile"}
    assert claims.has_scope("profile") and not claims.has_scope("email")
    bearer = f"Bearer {service_token}"
    assert verifier.authorize(bearer, scopes=["openid", "profile"]) == claims
    with pytest.raises(AuthorizationError) as denied:
        verifier.authorize(bearer, scopes=["profile", "email"])
    assert denied.value.status_code == 403
    assert denied.value.error == "insufficient_scope"

    # Change a significant character of the signature, keeping the JWT well formed.
    signed, signature = service_token.rsplit(".", 1)
    changed = "A" if signature[0] != "A" else "B"
    with pytest.raises(TokenVerificationError, match="signature"):
        verifier.verify(f"{signed}.{changed}{signature[1:]}")
    sdk = oauth.realm.sdk
    wrong_audience = TokenVerifier(oauth.realm.issuer, audience="another-api", session=sdk.session)
    with pytest.raises(TokenVerificationError, match="audience"):
        wrong_audience.verify(service_token)
    other = TokenVerifier(
        issuer_url(sdk.config.base_url, "master"), audience=oauth.client_id, session=sdk.session
    )
    other.load()
    with pytest.raises(TokenVerificationError):
        other.verify(service_token)

    # The minimum realm lifetime is 60s. Advance only PyJWT's clock to the signed exp.
    with patch("jwt.api_jwt.datetime") as clock:
        clock.now.return_value = datetime.fromtimestamp(claims.expires_at, timezone.utc)
        with pytest.raises(TokenExpiredError):
            verifier.verify(service_token)


def test_introspection_and_revocation(oauth: OAuthClient, service_token: str) -> None:
    session = oauth.realm.sdk.session
    verifier = TokenVerifier(
        oauth.realm.issuer,
        audience=oauth.client_id,
        introspection_client_id=oauth.client_id,
        introspection_client_secret=oauth.secret,
        introspect_always=True,
        session=session,
    )
    verified = verifier.verify(service_token)
    active = verifier.introspect(service_token)
    assert isinstance(active, AccessTokenClaims)
    assert active.subject == verified.subject == oauth.service_account_id
    assert active.issuer == verified.issuer == oauth.realm.issuer
    assert active.audience == verified.audience == [oauth.client_id]
    assert active.authorized_party == oauth.client_id
    assert active.expires_at == verified.expires_at
    assert active.scopes == verified.scopes
    assert active["token_type"] == "Bearer"
    assert "active" not in active.raw

    revoked = session.post(
        oauth.discovery["revocation_endpoint"],
        data={"token": service_token, "token_type_hint": "access_token"},
        auth=(oauth.client_id, oauth.secret),
        timeout=TIMEOUT,
        allow_redirects=False,
    )
    assert revoked.status_code == 200, revoked.text
    with pytest.raises(TokenVerificationError, match="not active"):
        verifier.introspect(service_token)
    with pytest.raises(TokenVerificationError, match="not active"):
        verifier.verify(service_token)


class LoginForm(HTMLParser):
    """Read just the hosted sign-in form, including HTML-escaped OAuth values."""

    def __init__(self) -> None:
        super().__init__()
        self.in_login = False
        self.action = ""
        self.fields: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "form":
            self.in_login = values.get("id") == "login-form"
            if self.in_login:
                self.action = values.get("action") or ""
        elif self.in_login and tag == "input" and values.get("type") == "hidden":
            name = values.get("name")
            if name:
                self.fields[name] = values.get("value") or ""

    def handle_endtag(self, tag: str) -> None:
        if tag == "form":
            self.in_login = False


def _sign_in(oauth: OAuthClient, username: str, password: str) -> dict[str, Any]:
    verifier = secrets.token_urlsafe(32)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    params = {
        "client_id": oauth.client_id,
        "redirect_uri": CALLBACK,
        "response_type": "code",
        "response_mode": "query",
        "scope": "openid profile email roles",
        "state": secrets.token_urlsafe(),
        "nonce": secrets.token_urlsafe(),
        "code_challenge": base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii"),
        "code_challenge_method": "S256",
        "prompt": "login",
    }
    login_url = f"{oauth.realm.issuer}/login"
    with requests.Session() as browser:
        start = browser.get(
            oauth.discovery["authorization_endpoint"],
            params=params,
            timeout=TIMEOUT,
            allow_redirects=False,
        )
        assert start.status_code == 302
        location = urljoin(start.url, start.headers["Location"])
        assert location.partition("?")[0] == login_url
        page = browser.get(location, timeout=TIMEOUT, allow_redirects=False)
        assert page.status_code == 200
        form = LoginForm()
        form.feed(page.text)
        assert urljoin(page.url, form.action) == login_url
        for key, value in params.items():
            assert form.fields[key] == value, key
        cookie_name = f"XSRF-TOKEN-{oauth.realm.name}"
        csrf = browser.cookies[cookie_name]
        assert csrf and form.fields["_csrf"] == csrf
        # requests doesn't send Secure cookies over loopback HTTP as browsers do.
        # Carry only this realm's cookie on this one same-origin, non-redirecting POST.
        signed_in = browser.post(
            login_url,
            data={**form.fields, "username": username, "password": password},
            cookies={cookie_name: csrf} if login_url.startswith("http://") else None,
            timeout=TIMEOUT,
            allow_redirects=False,
        )
        assert signed_in.status_code == 302
        callback = urlsplit(signed_in.headers["Location"])
        returned = parse_qs(callback.query)
        assert "error" not in returned
        assert callback._replace(query="").geturl() == CALLBACK
        assert returned["state"] == [params["state"]]
        [code] = returned["code"]
    return oauth.tokens(
        "authorization_code", code=code, redirect_uri=CALLBACK, code_verifier=verifier
    )


def test_hosted_authorization_code(oauth: OAuthClient, verifier: TokenVerifier) -> None:
    realm = oauth.realm
    users = realm.sdk.users
    username = f"reader-{realm.name}"
    email = f"{username}@example.com"
    user = users.create({"username": username, "email": email, "emailVerified": True})
    uid = user["id"]
    users.reset_password(uid, f"Temp-42!{secrets.token_hex(12)}", temporary=True)
    assert users.get(uid).get("passwordChangeRequired") is True
    password = f"Live-42!{secrets.token_hex(12)}"
    users.reset_password(uid, password, temporary=False)

    role = realm.sdk.roles.create({"name": f"reports-{realm.name}"})
    path = f"/users/{uid}/role-mappings/realm"
    realm.admin("POST", path, {"roleNames": [role["name"]]})

    tokens = _sign_in(oauth, username, password)
    claims = verifier.verify(tokens["access_token"])
    assert isinstance(claims, AccessTokenClaims)
    assert claims.issuer == realm.issuer
    assert claims.audience == [oauth.client_id]
    assert claims.authorized_party == oauth.client_id
    assert claims.subject == uid
    assert claims.preferred_username == username
    assert claims.email == email and claims["email_verified"] is True
    assert claims["sid"] == tokens["session_state"]
    assert claims.has_all_scopes(["openid", "profile", "email", "roles"])
    assert claims.has_realm_role(role["name"])
    with pytest.raises(TokenVerificationError, match="not an access token"):
        verifier.verify(tokens["id_token"])


def test_flask(oauth: OAuthClient, verifier: TokenVerifier, service_token: str) -> None:
    from flask import Flask

    from idenplane.integrations.flask import current_claims, require_token

    app = Flask(__name__)

    @app.get("/me")
    @require_token(verifier, scopes=["profile"])
    def me() -> dict[str, str | None]:
        return {"sub": current_claims().subject}

    limited = oauth.tokens("client_credentials", scope="openid")["access_token"]
    with app.test_client() as client:
        missing = client.get("/me")
        assert missing.status_code == 401
        assert missing.headers["WWW-Authenticate"] == "Bearer"
        assert missing.get_json()["error"] == "unauthorized"

        ok = client.get("/me", headers={"Authorization": f"Bearer {service_token}"})
        assert ok.status_code == 200
        assert ok.get_json() == {"sub": oauth.service_account_id}

        denied = client.get("/me", headers={"Authorization": f"Bearer {limited}"})
        assert denied.status_code == 403
        assert denied.get_json()["error"] == "insufficient_scope"
        assert 'error="insufficient_scope"' in denied.headers["WWW-Authenticate"]
        assert 'scope="profile"' in denied.headers["WWW-Authenticate"]


def test_fastapi(oauth: OAuthClient, verifier: TokenVerifier, service_token: str) -> None:
    from fastapi import Depends, FastAPI
    from fastapi.testclient import TestClient

    from idenplane.integrations.fastapi import require_token

    app = FastAPI()

    @app.get("/me")
    def me(
        claims: Annotated[AccessTokenClaims, Depends(require_token(verifier, scopes=["profile"]))],
    ) -> dict[str, str | None]:
        return {"sub": claims.subject}

    limited = oauth.tokens("client_credentials", scope="openid")["access_token"]
    with TestClient(app) as client:
        missing = client.get("/me")
        assert missing.status_code == 401
        assert missing.headers["WWW-Authenticate"] == "Bearer"
        assert missing.json()["detail"]["error"] == "unauthorized"

        ok = client.get("/me", headers={"Authorization": f"Bearer {service_token}"})
        assert ok.status_code == 200
        assert ok.json() == {"sub": oauth.service_account_id}

        denied = client.get("/me", headers={"Authorization": f"Bearer {limited}"})
        assert denied.status_code == 403
        assert denied.json()["detail"]["error"] == "insufficient_scope"
        assert 'error="insufficient_scope"' in denied.headers["WWW-Authenticate"]
        assert 'scope="profile"' in denied.headers["WWW-Authenticate"]
