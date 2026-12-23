---
id: oauth
title: OAuth Endpoints
description: Authorization, UserInfo, and logout endpoints for Idenplane
---

# OAuth Endpoints

This section documents the OAuth 2.0 and OpenID Connect endpoints for authorization, user info retrieval, and logout.

## Authorization Endpoint

```
GET /realms/:realmName/protocol/openid-connect/auth
```

The authorization endpoint initiates the OAuth 2.0 authorization code flow. It redirects the user to authenticate and authorize the client application.

### Query Parameters

| Parameter | Required | Description |
|-----------|----------|-------------|
| `client_id` | Yes | The client identifier |
| `redirect_uri` | Yes | The URI to redirect after authorization |
| `response_type` | Yes | Must be "code" for authorization code flow |
| `response_mode` | No | `query` (default), `fragment`, or `form_post` |
| `scope` | No | Space-separated list of scopes (default: "openid") |
| `state` | Recommended | CSRF protection token |
| `nonce` | Conditional | Required for implicit/hybrid flows, recommended for code |
| `code_challenge` | Conditional | PKCE challenge; required for public clients |
| `code_challenge_method` | Conditional | Must be "S256" when code_challenge provided |
| `prompt` | No | "none", "login", "consent" or "select_account" |
| `acr_values` | No | Requested ACR: `urn:idenplane:acr:password`, `urn:idenplane:acr:mfa` or `urn:idenplane:acr:webauthn` |
| `login_hint` | No | Username hint for pre-filling login form |
| `request` | No | Signed JWT request object. Send it with `client_id` and put all authorization parameters in the JWT |
| `request_uri` | No | A `request_uri` from the [pushed authorization request endpoint](#pushed-authorization-request-endpoint), sent with `client_id` instead of the parameters above. Only those are accepted; a `request_uri` pointing anywhere else is refused, never fetched |

For a by-value request, the outer `client_id` must match the signed `client_id`. Idenplane uses the authorization parameters from the JWT and refuses requests that contain both `request` and `request_uri`. See [signed authorization requests](/guides/fapi-2#signed-authorization-requests).

If the request object is invalid, Idenplane redirects with `error=invalid_request_object` and any outer `state` when the outer `redirect_uri` matches the client's registration. An unverified callback produces a 400 error page.

### Authorization Code Flow Example

```bash
# Direct user to authorization endpoint
https://localhost:3000/realms/master/protocol/openid-connect/auth \
  ?client_id=my-app \
  &redirect_uri=https://myapp.com/callback \
  &response_type=code \
  &scope=openid%20profile%20email \
  &state=xyz789 \
  &code_challenge=Kjcsjkk... \
  &code_challenge_method=S256
```

### Prompt Parameter

| Value | Description |
|-------|-------------|
| `none` | Do not display authentication UI; error if not authenticated |
| `login` | Force re-authentication even with existing session |
| `consent` | Force consent prompt even if previously granted |
| `select_account` | Show the sign-in page instead of reusing the session, so the user can sign in with another account. As in Keycloak, which keeps one account per browser, this is the same as `login` |

`none` cannot be combined with another value (`invalid_request`). The values combine otherwise: `select_account consent`, for example, shows the sign-in page and then the consent screen.

### Response

The authorization code or error and any `state` are returned to the registered `redirect_uri`. In `query` mode the response parameters are in the URL query. In `fragment` mode they are in the URL fragment. In `form_post` mode an auto-submitting form sends the parameters in a POST body to an HTTP or HTTPS callback. An unknown mode returns `invalid_request` in the query of a verified callback.

A successful query response looks like this.

```
https://myapp.com/callback?code=SplxlOBeZQQYbYS6WxSbIA&state=xyz789
```

On error, the user is redirected to the `redirect_uri` with error parameters:

```
https://myapp.com/callback?error=access_denied&error_description=The+user+denied+the+request&state=xyz789
```

## Pushed Authorization Request Endpoint

```
POST /realms/:realmName/protocol/openid-connect/ext/par/request
```

Takes the parameters of an authorization request in the body (`application/x-www-form-urlencoded`), with the client authenticated exactly as at the token endpoint ([RFC 9126](https://www.rfc-editor.org/rfc/rfc9126)). A public client sends its `client_id` and must use PKCE. A client can send its authorization parameters in a signed `request` JWT. The endpoint validates the authorization parameters before returning `201`.

```json
{
  "request_uri": "urn:ietf:params:oauth:request_uri:6esc_11ACC5bwc014ltc14eY22c",
  "expires_in": 60
}
```

Send the browser to the authorization endpoint with `client_id` and that `request_uri`. It can be used once, by that client, within `expires_in` seconds. Errors are JSON, as at the token endpoint: `invalid_client` (401), `invalid_request`, `unauthorized_client`, `unsupported_response_type`, `invalid_scope`, `invalid_target`, `invalid_request_object`. See [pushed authorization requests](/guides/pushed-authorization-requests).

## UserInfo Endpoint

```
GET /realms/:realmName/protocol/openid-connect/userinfo
```

Returns claims about the authenticated user. An enabled service account can also use its access token to read its `sub`. If the token omits `scope`, UserInfo does not run `openid` mappers for that account. A missing token returns 401 with a bare `WWW-Authenticate: Bearer` challenge. An invalid or expired token returns 401 with an `invalid_token` challenge and a JSON body containing `error` and `error_description`. A request that uses the DPoP authorization scheme receives a DPoP challenge.

### Request

```bash
curl -X GET "http://localhost:3000/realms/master/protocol/openid-connect/userinfo" \
  -H "Authorization: Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9..."
```

### Response

```json
{
  "sub": "user-uuid-123",
  "preferred_username": "johndoe",
  "email": "johndoe@example.com",
  "email_verified": true,
  "given_name": "John",
  "family_name": "Doe",
  "name": "John Doe",
  "updated_at": 1620000000
}
```

### Standard Claims

| Claim | Description |
|-------|-------------|
| `sub` | Subject identifier (user UUID) |
| `preferred_username` | User's username |
| `email` | User's email address |
| `email_verified` | Whether email has been verified |
| `given_name` | User's first name |
| `family_name` | User's last name |
| `name` | User's full display name |
| `picture` | URL to user's profile picture |
| `updated_at` | Last update timestamp |

## Logout Endpoints

### Logout Endpoint

```
GET  /realms/:realmName/protocol/openid-connect/logout
POST /realms/:realmName/protocol/openid-connect/logout
```

Ends the browser SSO session when presented and the OAuth session identified by a verified ID token hint. The browser can send the following parameters in a query or a form POST. A POST with only `state` returns 204 without ending the session. Repeated logout form fields return `invalid_request`. A POST with `refresh_token` ends the session identified by the refresh token and returns 204. See [Logout](../guides/authentication.mdx#logout).

### Logout Parameters

| Parameter | Required | Description |
|-----------|----------|-------------|
| `id_token_hint` | No | ID token identifying the OAuth session. It can be expired if its signature still verifies. |
| `client_id` | No | Client used to validate the redirect when the ID token hint is absent or unverifiable. Must match the client in a verified hint. |
| `post_logout_redirect_uri` | No | URI registered for the resolved client in this realm. Requires a verifiable `id_token_hint` or a `client_id`. |
| `state` | No | CSRF protection token |

### Request Example

```
GET /realms/master/protocol/openid-connect/logout \
  ?id_token_hint=eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9... \
  &post_logout_redirect_uri=https://myapp.com \
  &state=xyz789
```

A client with a registered back-channel logout URI is notified when its OAuth session ends. A request with only `client_id` clears browser SSO and leaves OAuth sessions active.

### Troubleshooting a refused logout redirect

If Idenplane refuses `post_logout_redirect_uri` on GET or form POST, it still signs the browser out and ends the session named by a verified hint. The browser receives a 302 to `/realms/{realmName}/login?error=msgLogoutReturnFailed`. Check the URI against the client's [registered redirects](./clients.md#redirect-uri-matching), including the path, query and trailing slash.

The server logs a warning with the realm, client and rejected URI. With `eventsEnabled` on, the admin API also returns the refusal even when the request had no session.

```http
GET /api/v1/admin/realms/{realmName}/events?type=LOGOUT_ERROR&clientId=my-app
```

The event has `error: invalid_post_logout_redirect_uri` and the URI in `details.post_logout_redirect_uri`. The warning and event omit control characters, redact known secret query values, credentials and fragments, and limit the URI to 512 characters. Request logs and traces mask the entire parameter.

The client comes from `client_id` or the verified ID token's audience. Omit the `clientId` filter if neither is available. When a session ends, its separate `LOGOUT` event also includes the client when known. For refresh-token logout, the stored token or session identifies the client, with the submitted `client_id` as a fallback for older tokens. For back-channel logout, the client comes from the verified logout token's audience.

## OpenID Connect Discovery

```
GET /realms/:realmName/.well-known/openid-configuration
```

Returns the OpenID Connect discovery document with endpoint locations and capabilities.

### Response

```json
{
  "issuer": "http://localhost:3000/realms/master",
  "authorization_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/auth",
  "token_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/token",
  "userinfo_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/userinfo",
  "jwks_uri": "http://localhost:3000/realms/master/protocol/openid-connect/certs",
  "introspection_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/token/introspect",
  "revocation_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/revoke",
  "end_session_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/logout",
  "response_types_supported": ["code"],
  "response_modes_supported": ["query", "fragment", "form_post"],
  "device_authorization_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/auth/device",
  "grant_types_supported": ["authorization_code", "client_credentials", "password", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code", "urn:ietf:params:oauth:grant-type:token-exchange", "urn:idenplane:params:oauth:grant-type:api-key"],
  "subject_types_supported": ["public"],
  "id_token_signing_alg_values_supported": ["RS256"],
  "scopes_supported": ["openid", "profile", "email", "roles", "offline_access"],
  "pushed_authorization_request_endpoint": "http://localhost:3000/realms/master/protocol/openid-connect/ext/par/request",
  "require_pushed_authorization_requests": false,
  "request_parameter_supported": true,
  "request_object_signing_alg_values_supported": ["RS256", "PS256", "ES256", "PS384", "PS512"],
  "require_signed_request_object": false,
  "request_uri_parameter_supported": true,
  "token_endpoint_auth_methods_supported": ["client_secret_post", "client_secret_basic", "private_key_jwt", "none"],
  "token_endpoint_auth_signing_alg_values_supported": ["RS256", "PS256", "ES256", "PS384", "PS512"],
  "introspection_endpoint_auth_methods_supported": ["client_secret_post", "client_secret_basic", "private_key_jwt", "none"],
  "introspection_endpoint_auth_signing_alg_values_supported": ["RS256", "PS256", "ES256", "PS384", "PS512"],
  "revocation_endpoint_auth_methods_supported": ["client_secret_post", "client_secret_basic", "private_key_jwt", "none"],
  "revocation_endpoint_auth_signing_alg_values_supported": ["RS256", "PS256", "ES256", "PS384", "PS512"],
  "claims_supported": ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "at_hash", "acr", "amr", "azp", "name", "email", "email_verified", "preferred_username", "given_name", "family_name", "updated_at", "realm_access", "resource_access"],
  "code_challenge_methods_supported": ["S256"],
  "ui_locales_supported": ["en", "es", "fr", "de", "pt", "zh", "ja", "ko", "ar", "ru"],
  "backchannel_logout_supported": true,
  "backchannel_logout_session_supported": true,
  "acr_values_supported": ["urn:idenplane:acr:password", "urn:idenplane:acr:mfa", "urn:idenplane:acr:webauthn"],
  "step_up_challenge_endpoint": "http://localhost:3000/realms/master/step-up/challenge",
  "step_up_verify_endpoint": "http://localhost:3000/realms/master/step-up/verify",
  "webauthn_registration_endpoint": "http://localhost:3000/realms/master/webauthn/register/options",
  "webauthn_authentication_endpoint": "http://localhost:3000/realms/master/webauthn/authenticate/options"
}
```

With mTLS client authentication enabled the document also lists the `tls_client_auth` methods and `mtls_endpoint_aliases`.

## JWKS Endpoint

```
GET /realms/:realmName/protocol/openid-connect/certs
```

Returns the public keys used to verify JWT signatures.

### Response

```json
{
  "keys": [
    {
      "kty": "RSA",
      "use": "sig",
      "kid": "key-id-123",
      "alg": "RS256",
      "n": "0N5r... (base64url-encoded modulus)",
      "e": "AQAB (base64url-encoded exponent)"
    }
  ]
}
```

## Backchannel Logout

```
POST /realms/:realmName/protocol/openid-connect/logout/backchannel
```

OIDC Backchannel Logout endpoint for logout propagation to clients.

### Request Body

```json
{
  "logout_token": "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

### Response

Returns HTTP 200 with empty body on success. Returns HTTP 400 for invalid logout tokens.

### Logout tokens sent to clients

In the other direction, Idenplane `POST`s a logout token to a client's registered `backchannelLogoutUri` when a session the client holds ends: the user signing out and, since 0.13.0, an admin ending one session or all of a user's, disabling or deleting the user, SCIM deactivation, a credential change, the SSO idle timeout, eviction at `maxSessionsPerUser`, a refresh token reused outside its retry window and a replayed authorization code. The token carries `iss`, `aud`, `iat`, `exp`, `jti`, `events`, `sub` and the ended session's `sid` (`sub` only when the user was signed out everywhere and the client does not set `backchannelLogoutSessionRequired`); never `nonce`. Its `typ` header is `logout+jwt`. See [Back-Channel Logout](../guides/authentication.mdx#back-channel-logout) for which sessions are announced and how delivery works.

## Endpoints Summary

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/auth` | GET | Authorization endpoint |
| `/token` | POST | Token endpoint |
| `/userinfo` | GET | UserInfo endpoint |
| `/logout` | GET/POST | Logout endpoint |
| `/logout/backchannel` | POST | Back-channel logout |
| `/revoke` | POST | Token revocation |
| `/token/introspect` | POST | Token introspection |
| `/auth/device` | POST | Device authorization |
| `/ext/par/request` | POST | Pushed authorization requests (RFC 9126) |
| `/certs` | GET | JSON Web Key Set |

Paths are relative to `/realms/:realmName/protocol/openid-connect`. The discovery document is at `/realms/:realmName/.well-known/openid-configuration`.
