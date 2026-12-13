<p align="center">
  <img src="https://idenplane.com/logo.svg" alt="Idenplane" width="60" />
</p>

<h2 align="center">idenplane</h2>

<p align="center">
  <strong>Official server-side Python SDK for <a href="https://idenplane.com">Idenplane</a></strong><br />
  <sub>Access-token verification for Python APIs (FastAPI, Flask), OIDC discovery and admin user management against the Idenplane realm-management API.</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.6.0-blue" alt="v0.6.0" />
  <img src="https://img.shields.io/badge/python-3.10%2B-blue" alt="Python 3.10+" />
  <img src="https://img.shields.io/badge/typed-mypy_strict-success" alt="mypy strict" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT" />
</p>

---

## Install

```bash
pip install idenplane
```

Requires Python 3.10 or newer. The runtime dependencies are `requests` and `PyJWT[crypto]`. The FastAPI and Flask integrations are extras: `pip install "idenplane[fastapi]"` or `"idenplane[flask]"`.

---

## Quick start

```python
from idenplane import Client, Config

# Or: Config.from_env() — reads IDENPLANE_BASE_URL, IDENPLANE_REALM,
# IDENPLANE_ADMIN_API_KEY and IDENPLANE_ADMIN_TOKEN.
cfg = Config(
    base_url="https://auth.example.com",
    realm="my-realm",
    admin_api_key="iak_...",  # scoped admin API key
)

with Client(cfg) as client:
    # OIDC discovery (cached for 5 minutes by default)
    oidc = client.discovery.get()
    print(oidc["token_endpoint"])

    # Create a user
    user = client.users.create(
        {
            "username": "alice",
            "email": "alice@example.com",
            "firstName": "Alice",
            "enabled": True,
        }
    )
    print(user["id"])
```

Use a scoped admin API key for automation. Set `admin_api_key` (or `IDENPLANE_ADMIN_API_KEY`) to send it in `x-admin-api-key`. The server's `ADMIN_API_KEY` also works in that header. For an interactive admin session, set `admin_token` (or `IDENPLANE_ADMIN_TOKEN`) to the admin JWT returned by `POST /admin/auth/login`. The SDK sends it as a Bearer token when no API key is configured. Public OIDC discovery needs neither credential.


---

## Protecting an API with access tokens

`idenplane.verify.TokenVerifier` validates the access tokens an Idenplane realm issues, so a Python API can accept them on its routes. FastAPI and Flask integrations are optional extras:

```bash
pip install "idenplane[fastapi]"   # or "idenplane[flask]"
```

### FastAPI

```python
from typing import Annotated

from fastapi import Depends, FastAPI
from idenplane.integrations.fastapi import require_token
from idenplane.verify import AccessTokenClaims, TokenVerifier

verifier = TokenVerifier(
    "https://auth.example.com/realms/my-realm",
    audience="my-spa",  # client ID(s) whose access tokens this API accepts
)
app = FastAPI()

OrdersReader = Annotated[AccessTokenClaims, Depends(require_token(verifier, scopes=["orders:read"]))]
Admin = Annotated[AccessTokenClaims, Depends(require_token(verifier, realm_roles=["admin"]))]


@app.get("/orders")
def list_orders(claims: OrdersReader) -> dict[str, str | None]:
    return {"user": claims.subject}


@app.delete("/orders/{order_id}")
def delete_order(order_id: str, claims: Admin) -> None: ...
```

`Depends(require_token(verifier, scopes=[...]))` as a default value works too. The dependency is a plain function, so FastAPI runs it in its thread pool and fetching the keys never blocks the event loop. A refused request gets an `HTTPException` with the `WWW-Authenticate` header and `{"error": ..., "error_description": ...}` as its `detail`.

### Flask

```python
from flask import Flask
from idenplane.integrations.flask import current_claims, require_token
from idenplane.verify import TokenVerifier

verifier = TokenVerifier("https://auth.example.com/realms/my-realm", audience="my-spa")
app = Flask(__name__)


@app.get("/orders")
@require_token(verifier, scopes=["orders:read"], client_roles={"billing": ["viewer"]})
def list_orders():
    return {"user": current_claims().subject}
```

### Any other framework

`verifier.authorize(authorization_header, scopes=..., realm_roles=..., client_roles=...)` returns the claims or raises `AuthorizationError`, which carries the status (`status_code`), the `WWW-Authenticate` value (`headers`) and a JSON body (`to_dict()`). For Django:

```python
from django.http import JsonResponse
from idenplane.verify import AuthorizationError


def orders(request):
    try:
        claims = verifier.authorize(request.headers.get("Authorization"), scopes=["orders:read"])
    except AuthorizationError as exc:
        return JsonResponse(exc.to_dict(), status=exc.status_code, headers=exc.headers)
    return JsonResponse({"user": claims.subject})
```

### What is checked

A token is accepted when:

- it is a JWS signed with a key of the realm's JWKS (found through discovery), with an asymmetric algorithm (`RS256` is what Idenplane uses; `PS*`, `ES*` and `EdDSA` are accepted too, `none` and `HS*` never);
- `iss` is the issuer exactly, and `aud` contains one of the audiences given;
- `exp` (required) has not passed and `nbf` has, with 30 seconds of clock skew (`leeway`);
- the `typ` claim is `Bearer`: ID tokens, logout tokens and admin tokens are signed with the same key and are refused;
- a certificate-bound token (`cnf.x5t#S256`, RFC 8705) comes with the client certificate it is bound to: pass `certificate=` (DER) or `certificate_thumbprint=` to `verify`/`authorize`. The integrations read it from the server when it provides one (the ASGI TLS extension, or `SSL_CLIENT_CERT` in the WSGI environ).

An audience is required (`ValueError` without one) unless you pass `verify_audience=False`: without the check, any token the realm issued to any of its clients would be accepted. An Idenplane access token's `aud` is the `client_id` of the client that requested it, plus any resource indicators (RFC 8707) it asked for.

The discovery document and keys are fetched on first use; call `verifier.load()` at start-up to fail fast. Keys are cached for 10 minutes (`jwks_cache_ttl`). A token signed with a key the cache does not know (the realm rotated its keys) makes the verifier fetch the JWKS again, at most once every 30 seconds (`jwks_refresh_interval`).

| Situation | Status | `WWW-Authenticate` |
|---|---|---|
| No `Authorization: Bearer` header | `401` | `Bearer` |
| Token refused | `401` | `Bearer error="invalid_token", error_description="..."` |
| Malformed header | `400` | `Bearer error="invalid_request", ...` |
| A required scope is missing | `403` | `Bearer error="insufficient_scope", scope="..."` |
| A required role is missing | `403` | none |
| The realm's keys cannot be reached | `503` | none |

### DPoP-bound access tokens

Set `dpop=True` to accept [RFC 9449](https://www.rfc-editor.org/rfc/rfc9449.html)
requests with `Authorization: DPoP <access_token>` and a single `DPoP` proof
header. The FastAPI and Flask integrations pass the proof, method and URL
automatically.

```python
from fastapi import Depends, FastAPI
from idenplane import AccessTokenClaims, TokenVerifier
from idenplane.integrations.fastapi import require_token

app = FastAPI()
verifier = TokenVerifier(
    "https://auth.example.com/realms/my-realm",
    audience="orders-api",
    dpop=True,
)

@app.get("/orders")
def list_orders(
    claims: AccessTokenClaims = Depends(require_token(verifier, scopes=["orders:read"])),
):
    return {"user": claims.subject}
```

In other frameworks, pass `dpop_proof=`, `method=` and `url=` to
`verifier.authorize()` along with the Authorization header. Use the
client-facing absolute URL and preserve the escaped request path. Behind a
reverse proxy, configure the framework with the public scheme, host and path
using trusted proxy settings. The verifier ignores query strings and fragments
when comparing the proof's URL.

The verifier accepts `ES256`, `ES384`, `EdDSA` (Ed25519 keys), `RS256` and
`PS256` proofs. It checks the access-token hash and the token's `cnf.jkt`
binding. Each request needs a fresh proof within 60 seconds of the verifier's
clock by default (`dpop_max_age=`). The default replay cache is in memory.
For multiple workers or replicas, pass a shared `dpop_replay_cache=` that
implements `DPoPReplayCache` and claims the key thumbprint and proof ID
atomically until the given expiry.

DPoP failures return a `WWW-Authenticate: DPoP` challenge with
`invalid_token` or `invalid_dpop_proof`. Unbound Bearer tokens still work.
Bound tokens require a verified proof and are refused by `verify(token)`
and when presented as Bearer.

### Verifying directly

```python
from idenplane.verify import TokenExpiredError, TokenVerificationError

try:
    claims = verifier.verify(token)
except TokenExpiredError:
    ...  # the client should refresh it
except TokenVerificationError:
    ...  # refused
# claims.subject, claims.scopes, claims.has_scope("orders:read"),
# claims.realm_roles, claims.has_realm_role("admin"),
# claims.client_roles("billing"), claims.has_client_role("billing", "viewer"),
# claims["custom_claim"], claims.raw
```

Other failures (the keys could not be fetched) raise `IdenplaneError`.

### Introspection

`introspection_client_id=` and `introspection_client_secret=` let the verifier ask the realm's introspection endpoint (RFC 7662), as a confidential client, about tokens that are not JWTs. With `introspect_always=True` it also introspects every JWT after checking it locally, so a revoked token is refused before it expires; that costs one request to Idenplane per call. The server answers `active: true` only to the client a token was issued to or a client named in its `aud`. `verifier.introspect(token)` does one introspection on demand.

Signatures are checked with [PyJWT](https://pyjwt.readthedocs.io/) (`PyJWT[crypto]`); the JWKS is fetched and cached by the SDK (with `requests`) so that refetching for unknown keys is rate-limited and symmetric keys are never used.

---

## User CRUD

```python
from idenplane import Client, Config, ListUsersOptions

with Client(Config.from_env()) as client:
    # Read
    user = client.users.get("user-id-123")

    # List with filters and pagination (page is 1-based, limit defaults to 20;
    # sent as the admin API's first/max). total counts every matching user.
    result = client.users.list(ListUsersOptions(page=1, limit=25, search="alice"))
    print(result["total"], "users")
    for u in result["users"]:
        print(u["username"])

    # Update
    user = client.users.update("user-id-123", {"email": "new@example.com"})

    # Reset password
    client.users.reset_password("user-id-123", "S3cret!", temporary=True)

    # Delete
    client.users.delete("user-id-123")
```

---

## Errors

All SDK errors inherit from `idenplane.IdenplaneError`. HTTP responses are
mapped to typed subclasses so callers can catch what they care about:

| Status | Exception            |
|--------|----------------------|
| 401/403 | `AuthError`         |
| 404    | `NotFoundError`      |
| 429    | `RateLimitError`     |
| 5xx    | `ServerError`        |
| other  | `IdenplaneError`     |

```python
from idenplane import Client, Config
from idenplane.exceptions import NotFoundError

with Client(Config.from_env()) as client:
    try:
        client.users.get("does-not-exist")
    except NotFoundError as exc:
        print("not found:", exc.status_code, exc.body)
```

---

## Discovery cache

`DiscoveryCache` is thread-safe and TTL-bounded (default 5 minutes). It is
exposed via `client.discovery.cache` for tests and advanced use:

```python
with Client(cfg) as client:
    client.discovery.get()  # network call
    client.discovery.get()  # cache hit
    client.discovery.invalidate()  # clear all realms
    client.discovery.refresh()  # forced refetch
```

---

## Development

```bash
git clone https://github.com/idenplane/idenplane.git
cd idenplane/packages/idenplane-python
python3 -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"
pytest -v
mypy idenplane
ruff check .
```

---

## License

MIT. See [LICENSE](./LICENSE).
