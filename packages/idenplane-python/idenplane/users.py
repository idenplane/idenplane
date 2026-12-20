"""User admin service.

Wraps the realm-management user endpoints with typed inputs and a single
:meth:`UserService._do_request` helper that sets ``Authorization``,
``Content-Type``, and ``Accept`` headers consistently. Mirrors the Go
SDK's ``UserService``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any
from urllib.parse import quote

import requests
from typing_extensions import NotRequired, TypedDict

from idenplane.exceptions import IdenplaneError

if TYPE_CHECKING:
    from idenplane.client import Client


class User(TypedDict, total=False):
    """User record returned by the admin API.

    The Idenplane admin API uses camelCase keys (``firstName``, ``lastName``,
    ``emailVerified``); they are exposed here exactly as returned to avoid
    surprising callers who consult the REST docs.

    ``createdAt`` and ``updatedAt`` are ISO 8601 timestamp strings (e.g.
    ``"2026-05-22T08:30:00.000Z"``) because Prisma serializes ``DateTime``
    columns to ISO strings on the wire.

    Fetch custom attributes separately with :meth:`UserService.get_attributes`.
    """

    id: str
    username: str
    email: str
    firstName: str
    lastName: str
    enabled: bool
    emailVerified: bool
    createdAt: str
    updatedAt: str
    groups: list[str]


class UserAttribute(TypedDict):
    """A stored user attribute and its realm definition metadata."""

    attributeId: str
    name: str
    displayName: str
    type: str
    value: str


class CreateUserRequest(TypedDict, total=False):
    """Create a user, then use :meth:`UserService.set_attributes` for custom attributes."""

    username: str
    email: NotRequired[str]
    firstName: NotRequired[str]
    lastName: NotRequired[str]
    enabled: NotRequired[bool]
    emailVerified: NotRequired[bool]


class UpdateUserRequest(TypedDict, total=False):
    """Partial update. Use :meth:`UserService.set_attributes` for custom attributes."""

    email: NotRequired[str]
    firstName: NotRequired[str]
    lastName: NotRequired[str]
    enabled: NotRequired[bool]
    emailVerified: NotRequired[bool]


@dataclass
class ListUsersOptions:
    """Filters and pagination for :meth:`UserService.list`.

    ``page`` is 1-based and ``limit`` (the page size) defaults to 20, the
    server's default. They are sent as the admin API's ``first``/``max``:
    ``first = (page - 1) * limit``, ``max = limit``.
    """

    page: int = 1
    limit: int = 20
    username: str | None = None
    email: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    search: str | None = None

    def to_query(self) -> dict[str, str]:
        """Render options as a flat query-parameter mapping."""
        page = max(self.page, 1)
        limit = self.limit if self.limit >= 1 else 20
        params: dict[str, str] = {
            "first": str((page - 1) * limit),
            "max": str(limit),
        }
        if self.username:
            params["username"] = self.username
        if self.email:
            params["email"] = self.email
        if self.first_name:
            params["firstName"] = self.first_name
        if self.last_name:
            params["lastName"] = self.last_name
        if self.search:
            params["search"] = self.search
        return params


class ListUsersResult(TypedDict):
    """Result wrapper returned by :meth:`UserService.list`."""

    total: int
    users: list[User]


class UserService:
    """Admin operations on the realm's users endpoint.

    Every method goes through :meth:`_do_request`, which sets the
    ``Authorization`` header on every call when an admin token is
    configured. This avoids the "missing auth header" bug class that the
    Go SDK previously suffered from.
    """

    def __init__(self, client: Client) -> None:
        self._client = client

    # ------------------------------------------------------------------ URLs

    def _users_url(self) -> str:
        return (
            f"{self._client.config.base_url_normalized()}"
            f"/admin/realms/{self._client.config.realm}/users"
        )

    def _user_url(self, user_id: str) -> str:
        return f"{self._users_url()}/{quote(user_id, safe='')}"

    # -------------------------------------------------------------- helpers

    def _do_request(
        self,
        method: str,
        url: str,
        *,
        json: Any | None = None,
        params: dict[str, str] | None = None,
    ) -> requests.Response:
        """Build, authenticate, and dispatch an admin API request.

        Delegates to :meth:`Client._do_request`, which sets ``Accept`` and
        ``User-Agent`` on every call, adds ``Content-Type: application/json``
        when a body is supplied, attaches ``Authorization`` when the client
        has an admin token configured, and raises the appropriate
        :class:`IdenplaneError` subclass for non-2xx responses. Kept as a
        method here (rather than calling ``self._client._do_request``
        directly at each call site) so ``RoleService``/``GroupService`` and
        this class share one implementation while every service still reads
        ``self._do_request(...)``.
        """
        return self._client._do_request(method, url, json=json, params=params)

    @staticmethod
    def _extract_id_from_location(location: str) -> str:
        """Parse the trailing path segment from a ``Location`` header."""
        cleaned = location.rstrip("/")
        if not cleaned:
            return ""
        idx = cleaned.rfind("/")
        if idx < 0:
            return cleaned
        return cleaned[idx + 1 :]

    @staticmethod
    def _parse_user_body(resp: requests.Response) -> User | None:
        """Decode a JSON user body or return ``None`` if absent/invalid."""
        if not resp.content:
            return None
        try:
            data = resp.json()
        except ValueError:
            return None
        if not isinstance(data, dict):
            return None
        return data  # type: ignore[return-value]

    @staticmethod
    def _user_payload(req: CreateUserRequest | UpdateUserRequest) -> dict[str, Any]:
        if "attributes" in req:
            raise ValueError(
                "The 'attributes' field is unsupported in create() and update(). "
                "Use set_attributes(user_id, attributes) with string values."
            )
        return dict(req)

    @staticmethod
    def _parse_attributes(resp: requests.Response) -> list[UserAttribute]:
        try:
            data = resp.json()
        except ValueError as exc:
            raise IdenplaneError(
                "user attributes: response was not valid JSON",
                status_code=resp.status_code,
                body=resp.text,
            ) from exc
        if not isinstance(data, list) or not all(
            isinstance(item, dict)
            and all(isinstance(item.get(key), str) for key in UserAttribute.__required_keys__)
            for item in data
        ):
            raise IdenplaneError(
                "user attributes: expected a list of user attribute records",
                status_code=resp.status_code,
                body=resp.text,
            )
        return data

    # --------------------------------------------------------------- public

    def create(self, req: CreateUserRequest) -> User:
        """Create a user and return the resulting record.

        The Idenplane admin API returns 201 with a ``Location`` header
        containing the new user's ID. We follow up with a ``GET`` to
        populate the full record. When the POST body itself already carries
        a full user representation (with an ``id``), it is returned as-is.

        Raises:
            ValueError: If the request includes ``attributes``. Call
                :meth:`set_attributes` with the new user's ID after creation.
            IdenplaneError: When neither the body nor the ``Location`` header
                yields a user ID. (We never silently return partial data.)
        """
        payload = self._user_payload(req)
        if not req.get("username"):
            raise ValueError("CreateUserRequest.username is required")

        resp = self._do_request("POST", self._users_url(), json=payload)

        body = self._parse_user_body(resp)
        location_id = self._extract_id_from_location(resp.headers.get("Location", ""))

        if body is not None and body.get("id"):
            return body

        user_id = location_id or (body.get("id") if body else None) or ""
        if not user_id:
            raise IdenplaneError(
                "create user: server did not return a Location header or id",
                status_code=resp.status_code,
                body=resp.text,
            )

        return self.get(user_id)

    def get(self, user_id: str) -> User:
        """Fetch a single user by ID."""
        if not user_id:
            raise ValueError("user_id is required")
        resp = self._do_request("GET", self._user_url(user_id))
        body = self._parse_user_body(resp)
        if body is None:
            raise IdenplaneError(
                "get user: response body was empty or invalid JSON",
                status_code=resp.status_code,
                body=resp.text,
            )
        return body

    def get_attributes(self, user_id: str) -> list[UserAttribute]:
        """Return the user's stored custom attributes in the realm's display order."""
        if not user_id:
            raise ValueError("user_id is required")
        resp = self._do_request("GET", f"{self._user_url(user_id)}/attributes")
        return self._parse_attributes(resp)

    def set_attributes(self, user_id: str, attributes: dict[str, str]) -> list[UserAttribute]:
        """Set string values by name and return all stored attributes for the user.

        The realm must already define each name. Omitted attributes keep
        their values. The server rejects unknown names and invalid values
        with HTTP 400.
        """
        if not user_id:
            raise ValueError("user_id is required")
        if not isinstance(attributes, dict) or any(
            not isinstance(name, str) or not isinstance(value, str)
            for name, value in attributes.items()
        ):
            raise TypeError("attributes must be a dictionary of string names and string values")
        resp = self._do_request(
            "PUT", f"{self._user_url(user_id)}/attributes", json={"attributes": attributes}
        )
        return self._parse_attributes(resp)

    def list(self, opts: ListUsersOptions | None = None) -> ListUsersResult:
        """List users with optional filters/pagination.

        The admin API answers ``{"users": [...], "total": n}``: ``users`` is
        the requested page and ``total`` counts every matching user, across
        all pages.
        """
        params = opts.to_query() if opts is not None else None
        resp = self._do_request("GET", self._users_url(), params=params)

        try:
            data = resp.json()
        except ValueError as exc:
            raise IdenplaneError(
                f"list users: response was not valid JSON: {exc}",
                status_code=resp.status_code,
                body=resp.text,
            ) from exc

        items = data.get("users") if isinstance(data, dict) else None
        total = data.get("total") if isinstance(data, dict) else None
        if not isinstance(items, list) or not isinstance(total, int):
            raise IdenplaneError(
                "list users: response was not a {users, total} object",
                status_code=resp.status_code,
                body=resp.text,
            )

        users: list[User] = []
        for item in items:
            if isinstance(item, dict):
                users.append(item)  # type: ignore[arg-type]
        return {"total": total, "users": users}

    def update(self, user_id: str, req: UpdateUserRequest) -> User:
        """Apply a partial update to ``user_id``.

        Fetches the updated record with a follow-up ``GET``. Raises
        :class:`NotFoundError` for unknown IDs and :class:`ValueError` for
        inline ``attributes``. Use :meth:`set_attributes` for custom attributes.
        """
        payload = self._user_payload(req)
        if not user_id:
            raise ValueError("user_id is required")
        self._do_request("PUT", self._user_url(user_id), json=payload)
        return self.get(user_id)

    def delete(self, user_id: str) -> None:
        """Delete the user with the given ID. Raises on unknown IDs."""
        if not user_id:
            raise ValueError("user_id is required")
        self._do_request("DELETE", self._user_url(user_id))

    def reset_password(
        self,
        user_id: str,
        password: str,
        *,
        temporary: bool = False,
    ) -> None:
        """Set a new password for the user.

        The server ignores ``temporary``.
        """
        if not user_id:
            raise ValueError("user_id is required")
        if not password:
            raise ValueError("password is required")
        url = f"{self._user_url(user_id)}/reset-password"
        body = {
            "password": password,
            "temporary": temporary,
        }
        self._do_request("PUT", url, json=body)
