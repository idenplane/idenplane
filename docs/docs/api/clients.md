---
id: clients
title: Clients API
description: Client application management endpoints for Idenplane
---

# Clients API

The Clients API provides endpoints for managing OAuth 2.0 / OpenID Connect client applications within a realm.

## Base URL

```
/admin/realms/:realmName/clients
```

## Authentication

All client endpoints require API key authentication:

```bash
-H "x-admin-api-key: your-api-key-here"
```

## List Clients

```
GET /admin/realms/:realmName/clients
```

Returns all clients in the realm as a JSON array. Client secrets are never returned.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/master/clients" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
[
  {
    "id": "client-uuid-123",
    "clientId": "my-web-app",
    "clientType": "CONFIDENTIAL",
    "name": "My Web Application",
    "description": "Main web application client",
    "enabled": true,
    "redirectUris": [
      "https://myapp.com/callback",
      "https://myapp.com/silent-renew"
    ],
    "webOrigins": ["https://myapp.com"],
    "grantTypes": ["authorization_code", "refresh_token", "client_credentials"],
    "requireConsent": true,
    "createdAt": "2024-01-01T00:00:00Z"
  }
]
```

Each entry has the fields of the [client object](#client-object-schema); the example is shortened.

## Create Client

```
POST /admin/realms/:realmName/clients
```

Creates a new OAuth client application.

### Request Body

| Field                               | Type     | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | -------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clientId`                          | string   | Yes      | Unique client identifier (at least 2 characters)                                                                                                                                                                                                                                                                                                                                                               |
| `name`                              | string   | No       | Human-readable name                                                                                                                                                                                                                                                                                                                                                                                            |
| `description`                       | string   | No       | Client description                                                                                                                                                                                                                                                                                                                                                                                             |
| `clientType`                        | string   | No       | `CONFIDENTIAL` (default) or `PUBLIC` (no secret; PKCE required)                                                                                                                                                                                                                                                                                                                                                |
| `publicClient`                      | boolean  | No       | Shorthand for `clientType: "PUBLIC"`; ignored when `clientType` is set                                                                                                                                                                                                                                                                                                                                         |
| `enabled`                           | boolean  | No       | Whether client is enabled (default: true)                                                                                                                                                                                                                                                                                                                                                                      |
| `redirectUris`                      | string[] | No       | Allowed redirect URIs, matched exactly. See [Redirect URI matching](#redirect-uri-matching).                                                                                                                                                                                                                                                                                                                   |
| `postLogoutRedirectUris`            | string[] | No       | Allowed `post_logout_redirect_uri` values, matched exactly. Falls back to `redirectUris` when empty.                                                                                                                                                                                                                                                                                                           |
| `allowInsecureWildcardRedirectUris` | boolean  | No       | **Insecure, for migration only.** Lets an entry ending in `/*` match any path below it, as before 0.11.0. Default `false`.                                                                                                                                                                                                                                                                                     |
| `webOrigins`                        | string[] | No       | Allowed CORS origins (`*` is refused)                                                                                                                                                                                                                                                                                                                                                                          |
| `grantTypes`                        | string[] | No       | Allowed grants: `authorization_code` (default), `refresh_token`, `client_credentials`, `urn:ietf:params:oauth:grant-type:device_code` (or its alias `device_code`), `urn:ietf:params:oauth:grant-type:token-exchange`, `urn:idenplane:params:oauth:grant-type:api-key`. Any other value is refused with `400`, `password` included (the password grant was removed in 1.0). See [Supported Flows](#supported-flows) |
| `requireConsent`                    | boolean  | No       | Require user consent (default: false)                                                                                                                                                                                                                                                                                                                                                                          |
| `backchannelLogoutUri`              | string   | No       | OIDC back-channel logout URL: receives a logout token when a session this client holds ends (sign-out, admin sign-out, credential change, idle timeout, session-limit eviction, refresh token reuse). See [Back-Channel Logout](../guides/authentication.mdx#back-channel-logout)                                                                                                                              |
| `backchannelLogoutSessionRequired`  | boolean  | No       | The client needs `sid` in logout tokens (default `true`). When `false`, signing a user out everywhere sends it one `sub`-only token per user instead of one per session                                                                                                                                                                                                                                        |
| `apiScopes`                         | string[] | No       | Names of this API's client scopes in the realm. Defaults to `[]`. A nonempty list requires a `resourceIdentifier`. Listing scopes here does not grant them to callers. |
| `requireApiScope`                   | boolean  | No       | Require at least one granted scope from `apiScopes` for every token targeting this API. Defaults to `false` in 1.7. Requires a nonempty list. |
| `resourceIdentifier`                | string   | No       | Makes the client a resource server (an API): its RFC 8707 resource identifier, an absolute URI without a fragment such as `https://api.example.com`, unique in the realm (`409` otherwise). A token requested with `resource` set to it has it as its `aud`, and this client may introspect such tokens. `null` or `""` removes it. See [Protecting an API](../guides/protecting-an-api.mdx)                   |
| `baseUrl`                           | string   | No       | The application's home page (Keycloak's "Home URL"): an absolute `http` or `https` URL. The account console's **My applications** page links to it for the users who may use the client; a client without one is not listed there. `null` or `""` removes it. See [Account Console](../guides/account-console.mdx#my-applications)                                                                             |
| `policyEnforcementMode`             | string   | No       | Whether the realm's authorization policies decide if this client gets a code or tokens for a user: `DISABLED` (default), `PERMISSIVE` (refused when a policy denies) or `ENFORCING` (issued only when a policy permits). A refused user gets `access_denied`. See [Authorization Decisions](../guides/authorization-decisions.mdx#policies-at-token-issuance)                                                  |
| `requiredAcr`                       | string   | No       | Minimum ACR for this client (step-up)                                                                                                                                                                                                                                                                                                                                                                          |
| `stepUpCacheDuration`               | integer  | No       | Seconds a step-up stays valid                                                                                                                                                                                                                                                                                                                                                                                  |
| `tokenEndpointAuthMethod`           | string   | No       | `client_secret_basic`, `client_secret_post`, `private_key_jwt`, `tls_client_auth`, `self_signed_tls_client_auth` or `none`                                                                                                                                                                                                                                                                                     |
| `jwks`                              | object   | No       | Public signing keys as a JWK Set for `private_key_jwt` or signed authorization requests                                                                                                                                                                                                                                                                                                                                                       |
| `requireSignedRequestObject` | boolean | No | Require a signed authorization request object by value or through PAR. Defaults to `false`. Requests can succeed once signing keys are registered through `jwks` or `jwksUri` |
| `jwksUri`                           | string   | No       | HTTPS URL of the client JWK Set for `private_key_jwt` or signed authorization requests                                                                                                                                                                                                                                                                                                                                        |
| `tokenExchangeAudiences`            | string[] | No       | Token exchange: the `clientId`s of the realm's clients this client may exchange a user's access token for a token to (default none, at most 50). Each must be a client of the realm. See [Token exchange](../guides/token-exchange.mdx)                                                                                                                                                                        |
| `requireDpopBoundTokens`            | boolean  | No       | Every token request must carry a DPoP proof (RFC 9449 §5.2), so every access token is DPoP-bound (default `false`). See [DPoP](../guides/dpop.mdx)                                                                                                                                                                                                                                                             |

The mTLS settings (`tlsClientAuth*`, `tlsClientCertificateBoundAccessTokens`) are described in [mTLS client authentication](../guides/mtls-client-auth.mdx), and `jwks` / `jwksUri` in [private_key_jwt client authentication](../guides/private-key-jwt.mdx). Token lifetimes are realm settings, not client settings. Any other field is rejected with `400`.

### Request Example

```bash
curl -X POST "http://localhost:3000/admin/realms/master/clients" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "clientId": "my-mobile-app",
    "name": "My Mobile Application",
    "description": "iOS and Android mobile app",
    "publicClient": true,
    "redirectUris": [
      "com.myapp://callback"
    ],
    "grantTypes": ["authorization_code", "refresh_token"]
  }'
```

### Response

```json
{
  "id": "client-uuid-789",
  "realmId": "realm-uuid-1",
  "clientId": "my-mobile-app",
  "clientType": "PUBLIC",
  "name": "My Mobile Application",
  "description": "iOS and Android mobile app",
  "enabled": true,
  "redirectUris": ["com.myapp://callback"],
  "postLogoutRedirectUris": [],
  "webOrigins": [],
  "grantTypes": ["authorization_code", "refresh_token"],
  "requireConsent": false,
  "backchannelLogoutUri": null,
  "backchannelLogoutSessionRequired": false,
  "serviceAccountUserId": null,
  "requiredAcr": null,
  "stepUpCacheDuration": 900,
  "tokenEndpointAuthMethod": "none",
  "createdAt": "2024-02-01T10:00:00Z",
  "updatedAt": "2024-02-01T10:00:00Z"
}
```

For a confidential client the response also carries the generated `clientSecret`, with `"secretDisplayedOnce": true` and a `secretWarning`. This is the only time the secret is shown. A confidential client with `client_credentials` in `grantTypes` also gets a service account user.

### Redirect URI matching

Since 0.11.0 a `redirect_uri` (and a `post_logout_redirect_uri`) must equal one of the client's registered values **character for character**, as the OAuth 2.0 Security BCP (RFC 9700 §2.1) and OAuth 2.1 require:

- Nothing is normalised. A different case in the scheme or host, a trailing slash, a `..` or `.` segment, a percent-encoded character or a query string that is not registered all fail.
- A redirect URI with a fragment (`#...`) is always refused, and cannot be registered (RFC 6749 §3.1.2).
- **Loopback redirect URIs of native apps match on any port** (RFC 8252 §7.3): `http://127.0.0.1/callback` registered allows `http://127.0.0.1:51234/callback`, and the same for `http://[::1]/...`. Only the port may differ, only for `http`, and only for these IP literals: `localhost` gets no such exception (RFC 8252 §8.3).
- A `*` is refused at registration, unless the client has `allowInsecureWildcardRedirectUris`.

**`allowInsecureWildcardRedirectUris` is insecure.** With it, a registered `https://app.example.com/app/*` matches any path below `/app/` (and `https://app.example.com/app` itself), so any page there, including an open redirect or user-controlled content, can receive the authorization code. Idenplane still refuses fragments, other origins, `..` and `.` segments and encoded `/`, `.` or `\` in the path of such a match, but that does not make it safe. It exists so that clients registered with wildcards before 0.11.0 keep working while they are moved to exact URIs: the 0.11.0 upgrade turns it on for every client that already had a `/*` entry, and `GET /admin/upgrade/health` lists those clients in the `wildcard_redirect_uris` warning. To move a client off it, register each exact callback URL your application sends, then set `allowInsecureWildcardRedirectUris` to `false` in the same update:

```bash
curl -X PUT "http://localhost:3000/admin/realms/my-realm/clients/my-web-app" \
  -H "x-admin-api-key: $ADMIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "redirectUris": ["https://myapp.com/callback", "https://myapp.com/silent-renew"],
    "allowInsecureWildcardRedirectUris": false
  }'
```

Turning the option off while a `/*` entry is still registered is refused with `400`, because that entry would silently never match.

Set `webOrigins` (CORS) to bare origins such as `https://app.example.com` or `http://localhost:3000`. The server removes a single trailing slash when saving an origin and when matching origins already stored with one. Paths, query strings, fragments, and `*` are refused. An existing Keycloak-style `+` entry can still be saved. Use concrete origins to grant CORS access.

## Get Client

```
GET /admin/realms/:realmName/clients/:clientId
```

Returns a single client. `:clientId` is the OAuth `clientId` or the client's `id` (UUID).

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/master/clients/client-uuid-789" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
{
  "id": "client-uuid-789",
  "realmId": "realm-uuid-1",
  "clientId": "my-mobile-app",
  "clientType": "PUBLIC",
  "name": "My Mobile Application",
  "description": "iOS and Android mobile app",
  "enabled": true,
  "redirectUris": ["com.myapp://callback"],
  "postLogoutRedirectUris": [],
  "webOrigins": [],
  "grantTypes": ["authorization_code", "refresh_token"],
  "requireConsent": false,
  "backchannelLogoutUri": null,
  "backchannelLogoutSessionRequired": false,
  "serviceAccountUserId": null,
  "requiredAcr": null,
  "stepUpCacheDuration": 900,
  "tokenEndpointAuthMethod": "none",
  "createdAt": "2024-02-01T10:00:00Z",
  "updatedAt": "2024-02-01T10:00:00Z"
}
```

## Update Client

```
PUT /admin/realms/:realmName/clients/:clientId
```

Updates an existing client. Only the fields you send change: `PUT` and `PATCH` behave the same. `clientId` cannot be changed; sending it is rejected with `400`.

### API scopes

To require one of the orders API's permissions, create the client scopes in this realm, then send `{"apiScopes":["orders:read","orders:write"],"requireApiScope":true}` on the resource server's client. The new list replaces the old one. Unknown names, a nonempty list without a resource identifier, or enabling enforcement without a scope return HTTP 400. To remove a configured API, send `{"resourceIdentifier":null,"apiScopes":[],"requireApiScope":false}`.

Deleting a client scope removes it from every API list. If you delete the last scope while enforcement is on, Idenplane refuses tokens for that API until you add a replacement or turn enforcement off. Realm exports store the switch and scope names. Repair an empty enforced list before importing the realm. The import requires every referenced scope in the export.

### Request Example

```bash
curl -X PUT "http://localhost:3000/admin/realms/master/clients/client-uuid-789" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My Mobile Application Updated",
    "description": "Updated description",
    "redirectUris": [
      "com.myapp://callback",
      "com.myapp://another-callback"
    ]
  }'
```

## Partial Update Client

```
PATCH /admin/realms/:realmName/clients/:clientId
```

Partially updates a client. Only provided fields are modified.

```bash
curl -X PATCH "http://localhost:3000/admin/realms/master/clients/client-uuid-789" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "description": "Updated via PATCH"
  }'
```

## Delete Client

```
DELETE /admin/realms/:realmName/clients/:clientId
```

Permanently deletes a client and all associated data including client credentials.

### Request Example

```bash
curl -X DELETE "http://localhost:3000/admin/realms/master/clients/client-uuid-789" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

Returns HTTP 204 No Content on success.

## Regenerate Client Secret

```
POST /admin/realms/:realmName/clients/:clientId/regenerate-secret
```

Generates a new client secret for confidential clients. The old secret is invalidated immediately.

:::warning Important
When regenerating a secret, immediately update your application's configuration with the new secret. There is no grace period.
:::

### Request Example

```bash
curl -X POST "http://localhost:3000/admin/realms/master/clients/client-uuid-123/regenerate-secret" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
{
  "clientId": "my-web-app",
  "clientSecret": "b3f1c2...64 hex characters...9e0a",
  "secretWarning": "Store this secret securely. It will not be shown again."
}
```

## Get Service Account

```
GET /admin/realms/:realmName/clients/:clientId/service-account-user
```

Returns the service account user of a client. A confidential client gets one when it is created with `client_credentials` in `grantTypes`; otherwise this returns `404`. Assign roles to this user to grant them to the client.

For a [client credentials request](../guides/authentication.mdx#client-credentials-grant) with `resource`, assign a default API scope to the client or have the caller request an assigned optional scope. Service account roles alone do not satisfy the requirement for a granted scope. If none remains, the token endpoint returns HTTP 400 `invalid_scope`.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/master/clients/client-uuid-123/service-account-user" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
{
  "id": "service-account-uuid-456",
  "username": "service-account-my-web-app",
  "enabled": true,
  "createdAt": "2024-01-01T00:00:00Z",
  "userRoles": []
}
```

## Client Object Schema

```json
{
  "id": "string (UUID)",
  "clientId": "string",
  "name": "string",
  "description": "string",
  "enabled": "boolean",
  "realmId": "string (UUID)",
  "clientType": "string (CONFIDENTIAL|PUBLIC)",
  "redirectUris": "string[] (URLs, matched exactly)",
  "postLogoutRedirectUris": "string[] (URLs, matched exactly)",
  "allowInsecureWildcardRedirectUris": "boolean (insecure, legacy; default false)",
  "webOrigins": "string[] (origins)",
  "grantTypes": "string[]",
  "requireConsent": "boolean",
  "backchannelLogoutUri": "string | null",
  "backchannelLogoutSessionRequired": "boolean",
  "idTokenSignedResponseAlg": "RS256 | ES256 | EdDSA | PS256 | PS384 | PS512 | null",
  "accessTokenSignedResponseAlg": "RS256 | ES256 | EdDSA | PS256 | PS384 | PS512 | null",
  "resourceIdentifier": "string (absolute URI) | null",
  "apiScopes": ["orders:read", "orders:write"],
  "requireApiScope": false,
  "baseUrl": "string (http(s) URL) | null",
  "policyEnforcementMode": "string (DISABLED|PERMISSIVE|ENFORCING)",
  "serviceAccountUserId": "string (UUID) | null",
  "requiredAcr": "string | null",
  "stepUpCacheDuration": "integer (seconds)",
  "tokenEndpointAuthMethod": "string | null",
  "jwks": "object (JWK Set) | null",
  "jwksUri": "string | null",
  "tokenExchangeAudiences": "string[]",
  "dynamicallyRegistered": "boolean (registered by the application itself)",
  "createdAt": "string (ISO 8601)",
  "updatedAt": "string (ISO 8601)"
}
```

## Error Responses

| Status | Error             | Description                        |
| ------ | ----------------- | ---------------------------------- |
| 400    | `ValidationError` | Invalid request body or parameters |
| 401    | `Unauthorized`    | Missing or invalid API key         |
| 404    | `NotFound`        | Client not found                   |
| 409    | `Conflict`        | Client ID already exists           |

## Supported Flows

The flows a client may use are the entries of its `grantTypes`:

| Flow                      | `grantTypes` entry                                | Description                                                                                                                                                                                                        |
| ------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authorization Code + PKCE | `authorization_code`                              | Recommended for web and mobile apps; PKCE is required for public clients                                                                                                                                           |
| Client Credentials        | `client_credentials`                              | Machine-to-machine authentication (confidential clients)                                                                                                                                                           |
| Refresh Token             | `refresh_token`                                   | Refresh expired access tokens                                                                                                                                                                                      |
| Device Authorization      | `urn:ietf:params:oauth:grant-type:device_code`    | Input-constrained devices. `device_code` is accepted as an alias                                                                                                                                                   |
| Token Exchange            | `urn:ietf:params:oauth:grant-type:token-exchange` | A confidential client trades a user's access token for one meant for another client of the realm (RFC 8693), for the audiences in its `tokenExchangeAudiences`. See [Token exchange](../guides/token-exchange.mdx) |
| Service account API key   | `urn:idenplane:params:oauth:grant-type:api-key`   | Accepted because discovery lists it, but it is a service account's grant, not a client's: listing it on a client changes nothing. See [Service account API keys](../guides/service-account-api-keys.mdx)           |

These are the grant types of the discovery document's `grant_types_supported`, plus the `device_code` alias. Creating or updating a client with any other entry is refused with `400`. A client stored by an earlier version or an importer with another entry (such as `implicit`) is still read and served as before; only writing that entry again is refused, so remove it when you next save the client's grant types. The password grant is the exception: 1.0 removed it, and `password` (or `urn:ietf:params:oauth:grant-type:mfa-otp`) stored on a client grants nothing, is left out of what the admin API returns and is dropped the next time the client is saved. See [Password grant (removed in 1.0)](../guides/authentication.mdx#password-grant-deprecated).

The implicit flow is not supported. SAML service providers are a separate resource: `/admin/realms/:realmName/saml-service-providers`.
