---
id: authentication
title: Authentication API
description: OAuth 2.0 and OpenID Connect token endpoints for Idenplane
---

# Authentication API

The Authentication API provides OAuth 2.0 and OpenID Connect token endpoints. All authentication flows use this API to obtain access tokens, refresh tokens, and ID tokens.

## Token Endpoint

```
POST /realms/:realmName/protocol/openid-connect/token
```

The token endpoint is the central OAuth 2.0 endpoint that handles all grant types. It supports both `application/json` and `application/x-www-form-urlencoded` content types.

### Request Parameters

The following parameters are supported based on the grant type:

| Parameter | Required | Description |
|-----------|----------|-------------|
| `grant_type` | Yes | The OAuth grant type |
| `client_id` | Conditional | The client identifier (every grant but the API key grant) |
| `client_secret` | Conditional | Required for confidential clients |
| `code` | Conditional | Required for authorization_code grant |
| `redirect_uri` | Conditional | Required for authorization_code grant |
| `code_verifier` | Conditional | Required for PKCE authorization_code |
| `refresh_token` | Conditional | Required for refresh_token grant |
| `scope` | No | Space-separated list of requested scopes: the built-in OIDC scopes and the client's own client scopes. See [Scopes](#scopes) |
| `resource` | No | URI of a resource server in the realm (RFC 8707). Repeat for several APIs. A token for a resource requires at least one granted scope, including when the code or refresh token already names the resource. Each API with `requireApiScope` enabled must have at least one of its `apiScopes` granted. See [Protecting an API](../guides/protecting-an-api.mdx) |
| `device_code` | Conditional | Required for device_code grant |
| `api_key` | Conditional | Required for the API key grant: a service account's API key |
| `acr_values` | No | Requested Authentication Context Class Reference |

### Grant Types

#### Authorization Code Grant

```bash
curl -X POST "http://localhost:3000/realms/master/protocol/openid-connect/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=authorization_code" \
  -d "client_id=my-app" \
  -d "code=eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9..." \
  -d "redirect_uri=https://myapp.com/callback" \
  -d "code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
```

**Response:**

```json
{
  "access_token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expires_in": 300,
  "refresh_token": "rt_8xq2k3j5h7...",
  "token_type": "Bearer",
  "id_token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9...",
  "scope": "openid profile email"
}
```

#### Client Credentials Grant

The client gets only an access token. The response and the token report the same granted scopes, excluding `openid` even when requested. A service account's `realm_access` and `resource_access` appear only when the corresponding roles are granted and nonempty.

With one or more `resource` values, the client must receive at least one scope. A default API scope counts. If none remains, the endpoint returns HTTP 400 `invalid_scope`. Assign a client scope to the client or request one it holds. This applies with or without a service account. For an [NHI OAuth client](../guides/nhi-credentials.mdx), assign a permission scope to the identity.

Without `resource`, a client with no granted scopes still receives a token for its own client ID unless that ID is itself a registered resource URI. Both the token and the response omit `scope`.

```bash
curl -X POST "http://localhost:3000/realms/master/protocol/openid-connect/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=client_credentials" \
  -d "client_id=my-service" \
  -d "client_secret=secret123" \
  -d "scope=read write"
```

**Response:**

```json
{
  "access_token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expires_in": 300,
  "token_type": "Bearer",
  "scope": "read write"
}
```

#### API Key Grant

A service account exchanges one of its API keys for a short-lived access token (an RFC 6749 §4.5 extension grant). No client authentication: the key is the credential. `scope` is optional and may only narrow the key's scopes. No refresh token or ID token is issued. See [Service Account API Keys](../guides/service-account-api-keys.mdx).

```bash
curl -X POST "http://localhost:3000/realms/master/protocol/openid-connect/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=urn:idenplane:params:oauth:grant-type:api-key" \
  -d "api_key=$API_KEY" \
  -d "scope=orders:read"
```

**Response:**

```json
{
  "access_token": "eyJ…",
  "expires_in": 300,
  "token_type": "Bearer",
  "scope": "orders:read"
}
```

A refused key is `invalid_grant` (400); a used-up rate limit or quota is `invalid_grant` with status 429 and `Retry-After` / `X-RateLimit-*` headers.

#### Refresh Token Grant

```bash
curl -X POST "http://localhost:3000/realms/master/protocol/openid-connect/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=refresh_token" \
  -d "client_id=my-app" \
  -d "refresh_token=rt_8xq2k3j5h7..."
```

### Error Responses

| Error | Description |
|-------|-------------|
| `invalid_request` | Missing or invalid parameter |
| `invalid_client` | Client authentication failed |
| `invalid_grant` | Invalid authorization code or refresh token |
| `invalid_scope` | HTTP 400. The caller requested a scope it does not hold, or the granted scopes do not meet a target resource server's scope requirement. This includes [token exchange](../guides/token-exchange.mdx). |
| `invalid_target` | A `resource` is not an absolute URI, names no resource server of the realm, or is not covered by the grant (RFC 8707) |
| `unauthorized_client` | Client not authorized for this grant type |
| `unsupported_grant_type` | Grant type not supported, including `password` and `mfa_otp`, removed in 1.0 (see [Password grant (removed in 1.0)](../guides/authentication.mdx#password-grant-deprecated)) |
| `authorization_pending` | Device code flow - authorization pending |
| `slow_down` | Device code flow - polling too fast |

**Error Response Format:**

```json
{
  "error": "invalid_grant",
  "error_description": "The authorization code has expired"
}
```

### Scopes

The grant determines which built-in scopes a client can receive. For example, `client_credentials` never grants `openid`. The client's custom default scopes apply automatically, and its optional scopes apply when requested. Asking for a client scope of the realm that is not assigned to the client returns `invalid_scope`. Idenplane ignores unknown scope names (RFC 6749 §3.3). The response's `scope` says what was granted. The API key grant and [NHI credentials](../guides/nhi-credentials.mdx) have their own permission rules.

### Response Headers

The token endpoint sets cache control headers as required by RFC 6749:

```http
Cache-Control: no-store
Pragma: no-cache
```

Up to 0.32.0, answers to the password grant also carried `Deprecation` and `Link` headers (RFC 9745). 1.0 removed the grant, and the token endpoint sends no deprecation headers any more.

## Token Response Fields

| Field | Description |
|-------|-------------|
| `access_token` | JWT access token for API authorization |
| `token_type` | Token type (always "Bearer") |
| `expires_in` | Token lifetime in seconds |
| `refresh_token` | Token for obtaining new access tokens |
| `id_token` | OpenID Connect ID token (when openid scope requested) |
| `scope` | Granted scopes, separated by spaces. Omitted when none were granted, including for user tokens. |

## Token Introspection

```
POST /realms/:realmName/protocol/openid-connect/token/introspect
```

Validate and introspect tokens. The caller must authenticate as a client: a confidential client with its secret (or HTTP Basic or a client certificate), a public client with its `client_id`. Without it the response is `401`.

An active token is described to the client it was issued to (its `azp`), and to a resource server it is meant for: a client whose `client_id` or resource identifier is in the token's `aud`, authenticated with a secret or a certificate (RFC 7662 §4). Any other client gets `{"active": false}`.

For every grant, a missing `scope` means no scopes were granted. Introspection omits `scope` for these access and refresh tokens, including older tokens with an empty scope string.

```bash
curl -X POST "http://localhost:3000/realms/master/protocol/openid-connect/token/introspect" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "client_id=my-app" \
  -d "client_secret=my-app-secret" \
  -d "token=eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9..." \
  -d "token_type_hint=access_token"
```

**Response (active token):**

```json
{
  "active": true,
  "sub": "user-uuid-123",
  "client_id": "my-app",
  "exp": 1620000000,
  "iat": 1619999700,
  "scope": "openid profile email"
}
```

**Response (inactive token):**

```json
{
  "active": false
}
```

## Revocation

```
POST /realms/:realmName/protocol/openid-connect/revoke
```

Revoke an access or refresh token. The caller authenticates as a client, as for introspection:

```bash
curl -X POST "http://localhost:3000/realms/master/protocol/openid-connect/revoke" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "client_id=my-app" \
  -d "client_secret=my-app-secret" \
  -d "token=rt_8xq2k3j5h7..." \
  -d "token_type_hint=refresh_token"
```

**Response:** HTTP 200 for a revoked or unknown token (RFC 7009). A token that was issued to a different client gets `403` with `{"error": "access_denied"}`, and a request without `token` gets `400`.

## Device Authorization Grant

For device code flow (RFC 8628), the device authorization endpoint is used to obtain device and user codes:

```
POST /realms/:realmName/protocol/openid-connect/auth/device
```

A confidential client authenticates here as at the token endpoint (secret, HTTP Basic or client certificate); a public client sends only its `client_id`.

```bash
curl -X POST "http://localhost:3000/realms/master/protocol/openid-connect/auth/device" \
  -d "client_id=my-app" \
  -d "client_secret=my-app-secret"
```

**Response:**

```json
{
  "device_code": "GmRhmhcxhwAzkoEqiMEg_DnyEysNkuNhszIySk9eS...",
  "user_code": "WDJB-MJHT",
  "verification_uri": "https://auth.example.com/realms/master/device",
  "verification_uri_complete": "https://auth.example.com/realms/master/device?user_code=WDJB-MJHT",
  "expires_in": 600,
  "interval": 5
}
```

The client then polls the token endpoint with the device_code until authorization is complete.
