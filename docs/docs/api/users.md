---
id: users
title: Users API
description: User management endpoints for Idenplane
---

# Users API

The Users API provides endpoints for managing users within a realm. All endpoints require admin authentication. Impersonation requires a signed-in admin user.

## Base URL

```
/admin/realms/:realmName/users
```

## List Users

```
GET /admin/realms/:realmName/users
```

Returns a paginated list of users in the realm, oldest first. Paging is `first`/`max`, like every admin list (see Pagination in the [API Reference](./index.mdx)).

### Query Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `first` | integer | 0 | Users to skip |
| `max` | integer | 20 | Users to return, at most 1000 |
| `search` | string | - | Free-text search across username, email, firstName, lastName |
| `username` | string | - | Filter by username (case-insensitive contains) |
| `email` | string | - | Filter by email (case-insensitive contains) |
| `firstName` | string | - | Filter by first name |
| `lastName` | string | - | Filter by last name |
| `q` | string | - | Custom attributes, Keycloak syntax: space-separated `key:value` pairs that must all match, e.g. `department:sales country:DE`. Quote a value with spaces: `team:"Platform Ops"` |
| `role` | string | - | Users who hold this realm role (with `roleClient`: this role of that client), directly, through a group or through a composite role |
| `roleClient` | string | - | The client (`client_id` or id) of `role` |
| `group` | string | - | Direct members of this group (id or name) |
| `exact` | boolean | false | Match whole values (ignoring case) of `search`, `username`, `email`, `firstName`, `lastName` and `q` instead of a part |

Text filters match a part of the value, ignoring case, unless `exact=true`. An unknown `role` or `group` matches no user.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/master/users?first=0&max=20&search=john" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
{
  "users": [
    {
      "id": "user-uuid-123",
      "realmId": "realm-uuid-1",
      "username": "johndoe",
      "email": "johndoe@example.com",
      "emailVerified": true,
      "firstName": "John",
      "lastName": "Doe",
      "enabled": true,
      "createdAt": "2024-01-15T10:30:00Z",
      "updatedAt": "2024-01-20T14:22:00Z"
    }
  ],
  "total": 45
}
```

## Create User

```
POST /admin/realms/:realmName/users
```

Creates a new user in the realm. The optional email, first name and last name may be omitted, set to `null` or sent as empty strings. Empty strings are stored as `null`.

### Request Body

| Field | Type | Required | Description |
|-------|------|---------|-------------|
| `username` | string | Yes | Unique username (at least 2 characters, no `<` or `>`) |
| `email` | string | No | User's email address |
| `firstName` | string | No | User's first name |
| `lastName` | string | No | User's last name |
| `enabled` | boolean | No | Whether user is enabled (default: true) |
| `emailVerified` | boolean | No | Email is verified (default: false) |
| `password` | string | No | Initial password (at least 8 characters; the realm's password policy applies) |
| `temporary` | boolean | No | With a password, require the user to change it at the next password sign-in (default: false) |

### Request Example

```bash
curl -X POST "http://localhost:3000/admin/realms/master/users" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "username": "janedoe",
    "email": "janedoe@example.com",
    "firstName": "Jane",
    "lastName": "Doe",
    "password": "securePassword123"
  }'
```

### Response

```json
{
  "id": "user-uuid-456",
  "username": "janedoe",
  "email": "janedoe@example.com",
  "firstName": "Jane",
  "lastName": "Doe",
  "enabled": true,
  "emailVerified": false,
  "createdAt": "2024-02-01T09:00:00Z",
  "updatedAt": "2024-02-01T09:00:00Z"
}
```

## Get User

```
GET /admin/realms/:realmName/users/:userId
```

Returns a single user by ID. The boolean `passwordChangeRequired` is true while a temporary password still needs to be changed.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/master/users/user-uuid-456" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
{
  "id": "user-uuid-456",
  "username": "janedoe",
  "email": "janedoe@example.com",
  "firstName": "Jane",
  "lastName": "Doe",
  "enabled": true,
  "emailVerified": false,
  "passwordChangeRequired": true,
  "createdAt": "2024-02-01T09:00:00Z",
  "updatedAt": "2024-02-01T09:00:00Z"
}
```

## Update User

```
PUT /admin/realms/:realmName/users/:userId
```

Updates an existing user. Only the fields you send change: `PUT` and `PATCH` behave the same. The username cannot be changed; sending `username` is rejected with `400`.

Send `null` or an empty string to remove the email, first name or last name. Clearing the email also clears its verified status. Omit a field to keep its stored value.

### Request Body

```json
{
  "email": "janedoe@example.com",
  "firstName": "Jane",
  "lastName": "Doe",
  "enabled": true,
  "emailVerified": true
}
```

### Request Example

```bash
curl -X PUT "http://localhost:3000/admin/realms/master/users/user-uuid-456" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "email": "janedoe@example.com",
    "firstName": "Jane",
    "lastName": "Doe"
  }'
```

## Partial Update User

```
PATCH /admin/realms/:realmName/users/:userId
```

Partially updates a user. Only provided fields are updated.

```bash
curl -X PATCH "http://localhost:3000/admin/realms/master/users/user-uuid-456" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "firstName": "Jane Elizabeth"
  }'
```

## Delete User

```
DELETE /admin/realms/:realmName/users/:userId
```

Permanently deletes a user and all associated data. Requires the `super-admin` admin role (the admin API key has it).

### Request Example

```bash
curl -X DELETE "http://localhost:3000/admin/realms/master/users/user-uuid-456" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

Returns HTTP 204 No Content on success.

## Reset Password

```
PUT /admin/realms/:realmName/users/:userId/reset-password
```

Sets or resets a user's password.

### Request Body

| Field | Type | Required | Description |
|-------|------|---------|-------------|
| `password` | string | Yes | New password |
| `temporary` | boolean | No | Require the user to change this password at the next password sign-in (default: false) |

With `"temporary": true`, the user enters the temporary password on the realm sign-in page and chooses a different password that meets the realm's policy before sign-in can finish. The realm issues no authorization code or tokens before the change. In a custom auth flow the browser restarts the original sign-in request after the change. Admin console sign-in and password step-up require the user to change a temporary password through the realm sign-in page first. Temporary passwords can be set for local accounts. Idenplane rejects temporary password requests for LDAP-managed accounts because the password and its change requirement would live in separate systems.

A successful password change clears `passwordChangeRequired`. An admin reset with `temporary: false` or with the field omitted also clears it.

**The user is signed out everywhere** (since 0.12.0). Setting the password ends every session the user has in the realm: OAuth sessions and their refresh tokens (offline tokens included), browser SSO sessions and forward-auth proxy sessions. For a `master` realm user, every admin console token they hold stops working too. Access tokens already issued stay valid until they expire (`accessTokenLifespan`, 5 minutes by default). The user signs in again with the new password.

### Request Example

```bash
curl -X PUT "http://localhost:3000/admin/realms/master/users/user-uuid-456/reset-password" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "password": "example-new-password-1",
    "temporary": true
  }'
```

### Response

Returns HTTP 204 No Content on success.

## Send Verification Email

```
POST /admin/realms/:realmName/users/:userId/send-verification-email
```

Sends or resends email verification to a user.

### Request Example

```bash
curl -X POST "http://localhost:3000/admin/realms/master/users/user-uuid-456/send-verification-email" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
{
  "message": "If the account exists, a verification email has been sent."
}
```

The answer is the same whether or not the user exists or has an e-mail address.

## Impersonate a user

Enable impersonation in the realm's security settings. Sign in as an admin who can manage the realm, open **Users**, select an enabled user other than yourself and choose **Impersonate**. The console shows the access token and refresh token once. Closing this panel hides the tokens and leaves the session running.

Under **Your active impersonations** on the same user page, find the session by its ID and expiry. Choose **End impersonation** and confirm the user and session ID. You can return to this page after a reload to end sessions you started. Only the admin who started a session can end it through this action.

Use an admin user's bearer token for these calls. The server rejects API keys with HTTP 403. Disabling impersonation in the realm prevents new sessions. You can still list and end your existing ones.

| Request | Result |
|---|---|
| `POST /admin/realms/:realmName/users/:userId/impersonate` | HTTP 200 with `access_token`, `refresh_token`, `token_type`, `expires_in` (seconds) and `impersonation_session_id`. |
| `GET /admin/realms/:realmName/impersonation/users/:userId` | Your active impersonations of this user in this realm, newest first. Each entry has `impersonationSessionId`, `createdAt` and `expiresAt`. The list contains no tokens. Use `first` and `max` for optional pagination. |
| `POST /admin/realms/:realmName/impersonation/end` | HTTP 204. Send the `impersonation_session_id` from the start response as `impersonationSessionId` in the JSON body. The OAuth session has a different ID. |

To end a session, send a JSON body like this one.

```json
{ "impersonationSessionId": "8b93c602-2f4c-47a4-9e96-4dc44c797998" }
```

Ending impersonation revokes the refresh tokens and removes the OAuth session. An API that verifies JWT signatures locally can still accept an issued access token until it expires. The server records `IMPERSONATION_START` and `IMPERSONATION_END` events and the corresponding admin actions.

## List Offline Sessions

```
GET /admin/realms/:realmName/users/:userId/offline-sessions
```

Lists all offline sessions for a user.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/master/users/user-uuid-456/offline-sessions" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
[
  {
    "id": "token-uuid-789",
    "sessionId": "session-uuid-1",
    "sessionStarted": "2024-02-01T10:00:00Z",
    "expiresAt": "2024-03-02T10:00:00Z",
    "createdAt": "2024-02-15T08:30:00Z"
  }
]
```

## Revoke Offline Session

```
DELETE /admin/realms/:realmName/users/:userId/offline-sessions/:tokenId
```

Revokes a specific offline session. `:tokenId` is the `id` from the list above.

### Request Example

```bash
curl -X DELETE "http://localhost:3000/admin/realms/master/users/user-uuid-456/offline-sessions/token-uuid-789" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

Returns HTTP 204 No Content on success.

## Error Responses

| Status | Error | Description |
|--------|-------|-------------|
| 400 | `ValidationError` | Invalid request body or parameters |
| 401 | `Unauthorized` | Missing or invalid API key |
| 404 | `NotFound` | User not found |
| 409 | `Conflict` | Username or email already exists |

## User Object Schema

```json
{
  "id": "string (UUID)",
  "realmId": "string (UUID)",
  "username": "string",
  "email": "string",
  "emailVerified": "boolean",
  "firstName": "string",
  "lastName": "string",
  "enabled": "boolean",
  "createdAt": "string (ISO 8601)",
  "updatedAt": "string (ISO 8601)"
}
```

Roles, groups and custom attributes are not part of the user object; they have their own endpoints (for example `/admin/realms/:realmName/users/:userId/role-mappings/realm`).
