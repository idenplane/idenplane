"""Idenplane Python SDK.

Server-side Python SDK for Idenplane: access-token verification for APIs
(:mod:`idenplane.verify`, with FastAPI and Flask integrations in
:mod:`idenplane.integrations`), and the admin API: OIDC discovery, user
management, role management, and group management. Mirrors the Go SDK
(``idenplane-go``) feature-for-feature.

Quick start::

    from idenplane import Client, Config

    with Client(Config(
        base_url="https://auth.example.com",
        realm="my-realm",
        admin_api_key="iak_...",
    )) as client:
        oidc = client.discovery.get("my-realm")
        user = client.users.create({"username": "alice", "enabled": True})

    verifier = TokenVerifier(
        "https://auth.example.com/realms/my-realm", audience="my-spa"
    )
    claims = verifier.verify(access_token)
"""

from idenplane._version import __version__
from idenplane.client import Client, Config
from idenplane.discovery import DiscoveryCache, DiscoveryService, OpenIDConfiguration
from idenplane.dpop import DPoPReplayCache, MemoryDPoPReplayCache
from idenplane.exceptions import (
    AuthError,
    IdenplaneError,
    NotFoundError,
    RateLimitError,
    ServerError,
)
from idenplane.groups import CreateGroupRequest, Group, GroupService, UpdateGroupRequest
from idenplane.roles import CreateRoleRequest, Role, RoleService, UpdateRoleRequest
from idenplane.users import (
    CreateUserRequest,
    ListUsersOptions,
    ListUsersResult,
    UpdateUserRequest,
    User,
    UserAttribute,
    UserService,
)
from idenplane.verify import (
    AccessTokenClaims,
    AuthorizationError,
    TokenExpiredError,
    TokenVerificationError,
    TokenVerifier,
)

__all__ = [
    "AccessTokenClaims",
    "AuthError",
    "AuthorizationError",
    "Client",
    "Config",
    "CreateGroupRequest",
    "CreateRoleRequest",
    "CreateUserRequest",
    "DPoPReplayCache",
    "DiscoveryCache",
    "DiscoveryService",
    "Group",
    "GroupService",
    "IdenplaneError",
    "ListUsersOptions",
    "ListUsersResult",
    "MemoryDPoPReplayCache",
    "NotFoundError",
    "OpenIDConfiguration",
    "RateLimitError",
    "Role",
    "RoleService",
    "ServerError",
    "TokenExpiredError",
    "TokenVerificationError",
    "TokenVerifier",
    "UpdateGroupRequest",
    "UpdateRoleRequest",
    "UpdateUserRequest",
    "User",
    "UserAttribute",
    "UserService",
    "__version__",
]
