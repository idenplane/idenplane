---
id: options
title: Configuration Options
sidebar_position: 2
description: Reference for the realm, client and related settings available through the Admin API and Admin Console.
---

# Configuration Options

This reference covers the settings you make per realm, through the Admin Console or the Admin API. Server-wide settings are [environment variables](./environment-variables.md). The SDKs are client libraries for signing users in; they do not change realm settings.

The admin API rejects a field it does not know with `400`, so use the names below exactly. The full list of fields for each endpoint is in the server's own OpenAPI reference at `/api`.

---

## Quick Reference by Category

| Category | Description | Key Options |
|----------|-------------|-------------|
| [Realms](#realm-configuration) | Top-level tenant settings | name, displayName, enabled |
| [Security](#security-configuration) | Sign-in and registration | registrationAllowed, mfaRequired, webAuthnEnabled |
| [Themes](#theme-configuration) | UI customization | loginTheme, accountTheme, emailTheme |
| [Email](#email-configuration) | SMTP and email providers | smtpHost, smtpPort, smtpFrom, emailProvider |
| [Sessions](#session-configuration) | Session management | refreshTokenLifespan, maxSessionsPerUser |
| [Clients](#client-configuration) | OAuth client settings | clientId, clientType, redirectUris, grantTypes |
| [Password Policy](#password-policy) | Password requirements | passwordMinLength, passwordRequireDigits |
| [MFA](#mfa-configuration) | Multi-factor authentication | mfaRequired, smsMfaEnabled |
| [Brute Force](#brute-force-protection) | Login attack protection | bruteForceEnabled, maxLoginFailures, lockoutDuration |
| [Events](#event-configuration) | Audit logging | eventsEnabled, adminEventsEnabled |

---

## Realm Configuration

Realms are top-level tenants in Idenplane, each with isolated user pools, clients, and configuration.

### Core Realm Settings

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `name` | string | — | Unique realm name, used in URLs. Set at creation; it cannot be changed |
| `displayName` | string | — | Human-readable name shown in UI |
| `enabled` | boolean | `true` | Whether the realm is active |
| `defaultLocale` | string | `en` | Language of the hosted pages when nothing else picks one, and of emails to users with no saved language. See [Languages](../guides/custom-themes.mdx#languages) |
| `supportedLocales` | string[] | `[]` | Languages the hosted pages and emails may use; empty = every bundled language |

### API Endpoints

```
GET    /admin/realms/{realm}
POST   /admin/realms
PUT    /admin/realms/{realm}      # partial update, same as PATCH
PATCH  /admin/realms/{realm}
DELETE /admin/realms/{realm}
GET    /admin/realms/{realm}/export
POST   /admin/realms/import
```

See [Realms API](../api/realms.md).

---

## Security Configuration

### Sign-in and Registration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `registrationAllowed` | boolean | **`true`** | Self-registration on the hosted pages. It is on for a new realm: turn it off if users should not sign themselves up |
| `captchaEnabled` | boolean | `false` | Require a CAPTCHA (reCAPTCHA v3 or hCaptcha) for self-registration; see [Self-Registration and CAPTCHA](/guides/registration-captcha) |
| `magicLinkEnabled` | boolean | `false` | Passwordless sign-in by e-mailed link |
| `webAuthnEnabled` | boolean | `false` | Passkeys (WebAuthn) |
| `impersonationEnabled` | boolean | `false` | Let admins impersonate users |
| `impersonationMaxDuration` | integer | `1800` | Longest impersonation session, in seconds |
| `bruteForceEnabled` | boolean | `true` for new realms | Temporary account lockout after repeated failed sign-ins. See [Brute Force Protection](#brute-force-protection). |

---

## Theme Configuration

### Theme Settings

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `loginTheme` | string | `idenplane` | Theme for the login, registration and password-reset pages |
| `accountTheme` | string | `idenplane` | Theme for the account pages |
| `emailTheme` | string | `idenplane` | Theme for e-mails |
| `themeName` | string | — | Theme preset |
| `theme` | object | — | Color overrides |

The built-in themes are `idenplane` and `midnight`. Their templates are Handlebars (`.hbs`) files under `themes/<name>/login`, `account` and `email`.

### Custom Themes

Build a theme through the theme API (the console's visual Theme Builder is not finished and is hidden unless the console is built with `VITE_THEME_BUILDER=true`):

```
GET    /admin/realms/{realm}/themes
POST   /admin/realms/{realm}/themes
PUT    /admin/realms/{realm}/themes/{id}
DELETE /admin/realms/{realm}/themes/{id}
```

See [Custom Themes](../guides/custom-themes.mdx).

---

## Email Configuration

### SMTP Settings

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `smtpHost` | string | — | SMTP server hostname |
| `smtpPort` | integer | `587` | SMTP port |
| `smtpSecure` | boolean | `false` | Implicit TLS (port 465). With `false`, STARTTLS is used when the server offers it |
| `smtpUser` | string | — | SMTP username |
| `smtpPassword` | string | — | SMTP password (encrypted at rest) |
| `smtpFrom` | string | `noreply@<smtpHost>` | Sender: one address, with or without a name (`noreply@example.com` or `Acme <noreply@example.com>`). Anything else is refused with `400` |
| `emailProvider` | string | `smtp` | `smtp`, `resend`, `sendgrid`, `mailgun` or `postmark` |
| `emailProviderConfig` | object | — | The chosen API provider's settings |

### Test Email Configuration

```bash
curl -X POST http://localhost:3000/admin/realms/{realm}/email/test \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "user@example.com"
  }'
```

`POST /admin/realms/{realm}/smtp/test` sends a test message to the realm's own sender address. Both answer `200` only when the provider accepted the message; otherwise `400` (no usable settings, bad address) or `502` (the provider refused it or could not be reached), with the reason in `message`.

---

## Session Configuration

### Session Timeouts

These are the realm settings that bound a session. All values are seconds.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `accessTokenLifespan` | integer | `300` | Access token lifetime |
| `refreshTokenLifespan` | integer | `1800` | Refresh token lifetime. Also the lifetime of the OAuth session it belongs to: refreshing does not extend the session. |
| `offlineTokenLifespan` | integer | `2592000` | Lifetime of an offline session: one created with `offline_access`. It is counted from sign-in, and each rotated offline token is valid until then. Refreshing does not extend it, and there is no separate offline idle timeout. |
| `maxSessionsPerUser` | integer | `10` | Sessions per user; the oldest is ended when a new one would go over. Offline sessions don't count and are never ended by it (since 0.12.0). `0` means no limit. |
| `ssoSessionIdleTimeout` | integer | `0` (off) | Idle timeout, since 0.12.0 (Keycloak's setting of the same name). A browser SSO session not used for this long ends, and a normal refresh token not used for this long expires. `0` turns it off; otherwise at least `60`. Offline sessions are not affected. See [Idle timeout](#idle-timeout). |
| `ssoSessionMaxLifespanRememberMe` | integer | `2592000` | Lifetime of a browser SSO session created with "remember me", and of its cookie, since 0.17.0 (Keycloak's setting of the same name). Never less than `refreshTokenLifespan`. `0` turns remember-me off. At most `31536000`. See [Remember me](#remember-me). |
| `ssoSessionIdleTimeoutRememberMe` | integer | `0` | Idle timeout of a remembered browser SSO session, since 0.17.0 (Keycloak's setting of the same name). `0` means `ssoSessionIdleTimeout` applies; otherwise at least `60`. Refresh tokens are not affected. See [Remember me](#remember-me). |

A session ends at its expiry: the refresh grant and token introspection refuse a refresh token whose session has expired, and an hourly job deletes expired sessions. Before 0.11.0 an offline session got the `refreshTokenLifespan` expiry, so offline tokens stopped working after about an hour.

The hosted-login SSO cookie lasts for the browser session. With "remember me" it lasts as long as the remembered session: see [Remember me](#remember-me).

#### Idle timeout

`ssoSessionIdleTimeout` ends a session that is not used for that many seconds, before its maximum lifetime (`refreshTokenLifespan`):

- **Browser SSO session** (the `IDENPLANE_SESSION` cookie). Using it means an authorization request that reads the cookie (sign-in to an app, silent SSO, SAML), or a hosted page such as the account console. A session not used for longer than the timeout is refused and deleted; the user signs in again. Idle sessions are not listed or counted as active, and the hourly clean-up deletes them.
- **OAuth session** (refresh tokens). Each normal refresh token is issued for at most the timeout, so a client that does not refresh within it has to sign the user in again. Every refresh issues a new token with a new window. Since 0.13.0 the hourly clean-up deletes a session whose refresh tokens have all expired this way (before, it stayed listed until its maximum lifetime) and sends the clients it was used with a [back-channel logout](../guides/authentication.mdx#back-channel-logout) token.
- **Offline sessions** (`offline_access`) are not affected: they live for `offlineTokenLifespan`.

**Default: off (`0`), for new and upgraded realms.** With the default `refreshTokenLifespan` of 30 minutes an idle timeout adds little; it matters once you raise the maximum lifetime, for example an 8 or 10 hour working-day session with a 30-minute idle timeout (`refreshTokenLifespan: 36000`, `ssoSessionIdleTimeout: 1800`, Keycloak's defaults). It is off by default so that upgrading never signs anyone out.

**Choosing a value.** Make it longer than `accessTokenLifespan`. A client that refreshes only when its access token has expired is otherwise signed out between two refreshes.

**Precision.** The last use of a browser session is written at most once a minute (more often for a timeout under 4 minutes), so a session can end up to a minute before the exact timeout, never after it. Activity is recorded even while the timeout is off, so turning it on judges each session by its real last use. Sessions that existed when you upgraded to 0.12.0 count as used at the upgrade.

**Changing the value.** A browser session is judged by the current value at each use. A refresh token keeps the expiry it was issued with, so a new value applies to an OAuth session from its next refresh.

#### Remember me

When the user ticks "remember me" on the hosted login page, the browser SSO session is remembered (since 0.17.0):

- It lives for `ssoSessionMaxLifespanRememberMe` seconds from sign-in (30 days by default), or for `refreshTokenLifespan` if that is longer. The `IDENPLANE_SESSION` cookie gets a `Max-Age` of the same length, so it survives a browser restart.
- Its idle timeout is `ssoSessionIdleTimeoutRememberMe` when that is above `0`, else `ssoSessionIdleTimeout`, as in Keycloak. For example, `ssoSessionIdleTimeout: 1800` with `ssoSessionIdleTimeoutRememberMe: 604800` ends a normal session after 30 minutes unused, and a remembered one after 7 days unused. With both at `0` a remembered session has no idle timeout.

Without "remember me" the session lives for `refreshTokenLifespan` and the cookie lasts for the browser session. `ssoSessionMaxLifespanRememberMe: 0` turns remember-me off for the realm: ticking the box then changes nothing.

Remember-me is about the browser SSO session only. OAuth sessions and their refresh tokens keep `refreshTokenLifespan` and `ssoSessionIdleTimeout`, and offline sessions keep `offlineTokenLifespan`. While the remembered SSO session lasts, an application whose refresh token has expired can send the user through the authorization endpoint again and get new tokens without a password prompt.

A session's lifetime is fixed when it is created, so a new `ssoSessionMaxLifespanRememberMe` applies to the next sign-ins. The idle timeouts are read at each use. Sessions created before 0.17.0 are not remembered.

### API Endpoints

```
GET   /admin/realms/{realm}
PATCH /admin/realms/{realm}
GET   /admin/realms/{realm}/sessions
GET   /admin/realms/{realm}/users/{userId}/sessions
```

All lifetimes are integers in seconds.

---

## Client Configuration

### Client Settings

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `clientId` | string | — | Unique client identifier (required) |
| `name` | string | — | Human-readable client name |
| `description` | string | — | Client description |
| `enabled` | boolean | `true` | Client is active |
| `clientType` | string | `CONFIDENTIAL` | `CONFIDENTIAL` or `PUBLIC` (no secret; PKCE required) |
| `publicClient` | boolean | — | Shorthand for `clientType: "PUBLIC"` |
| `requireConsent` | boolean | `false` | Require explicit consent |
| `redirectUris` | string[] | — | Allowed redirect URIs |
| `postLogoutRedirectUris` | string[] | — | Allowed `post_logout_redirect_uri` values; falls back to `redirectUris` when empty |
| `webOrigins` | string[] | — | Allowed CORS origins (`*` is refused) |
| `grantTypes` | string[] | `["authorization_code"]` | Allowed grants: `authorization_code`, `refresh_token`, `client_credentials`, `urn:ietf:params:oauth:grant-type:device_code` |
| `tokenEndpointAuthMethod` | string | — | `client_secret_basic`, `client_secret_post`, `private_key_jwt`, `tls_client_auth`, `self_signed_tls_client_auth` or `none` |
| `jwks` / `jwksUri` | object / string | — | `private_key_jwt`: the client's public keys, inline or at a URL (exactly one); see [private_key_jwt](../guides/private-key-jwt.mdx) |
| `backchannelLogoutUri` | string | — | OIDC back-channel logout URL |
| `requiredAcr` | string | — | Minimum ACR for this client |
| `resourceIdentifier` | string | — | Registers the client as a [resource server](../guides/protecting-an-api.mdx) with an absolute URI unique in the realm and without a fragment. |
| `apiScopes` | string[] | `[]` | Client scope names this API accepts. Requires a resource identifier. Assign permissions to each caller separately. |
| `requireApiScope` | boolean | `false` | Since 1.7, require at least one of this API's scopes on each access token for it, including on refresh. Requires a nonempty `apiScopes` list. |

The secret of a confidential client is generated by the server and shown once, in the create response and when you regenerate it. Token lifetimes are realm settings.

### API Endpoints

```
GET    /admin/realms/{realm}/clients
POST   /admin/realms/{realm}/clients
GET    /admin/realms/{realm}/clients/{id}
PUT    /admin/realms/{realm}/clients/{id}      # partial update, same as PATCH
DELETE /admin/realms/{realm}/clients/{id}
POST   /admin/realms/{realm}/clients/{id}/regenerate-secret
```

### Create a Client

```bash
curl -X POST http://localhost:3000/admin/realms/{realm}/clients \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "clientId": "my-app",
    "name": "My Application",
    "description": "My application using Idenplane",
    "clientType": "CONFIDENTIAL",
    "redirectUris": ["http://localhost:3000/callback"],
    "webOrigins": ["http://localhost:3000"],
    "grantTypes": ["authorization_code", "refresh_token", "client_credentials"]
  }'
```

See [Clients API](../api/clients.md).

---

## Password Policy

The password policy is a set of realm fields. Passwords are hashed with Argon2id.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `passwordMinLength` | integer | `8` | Minimum password length |
| `passwordRequireUppercase` | boolean | `false` | At least one uppercase letter |
| `passwordRequireLowercase` | boolean | `false` | At least one lowercase letter |
| `passwordRequireDigits` | boolean | `false` | At least one digit |
| `passwordRequireSpecialChars` | boolean | `false` | At least one special character |
| `passwordHistoryCount` | integer | `0` | Recent passwords that cannot be reused; the current one always counts, an imported one included |
| `passwordMaxAgeDays` | integer | `0` | Days until a password expires; `0` never |
| `passwordBreachCheck` | boolean | `false` | Refuse a new password found in the [Pwned Passwords](https://haveibeenpwned.com/Passwords) breach list |
| `passwordBreachMinCount` | integer | `1` | With `passwordBreachCheck`: times a password must appear in the list to be refused |

### Breached passwords

With `passwordBreachCheck` on, every new password is looked up in Have I Been Pwned's Pwned Passwords list: at registration, a reset by email, a change in the account console or on the expired-password page, an admin setting it, and SCIM. A password that appears in the list at least `passwordBreachMinCount` times is refused with "Password has appeared in a data breach and cannot be used". NIST SP 800-63B asks for this check.

- **Only a hash prefix leaves the server (k-anonymity).** Idenplane computes the SHA-1 of the password and sends only its first 5 hex characters to `https://api.pwnedpasswords.com/range/{prefix}`. The service answers with the several hundred hash suffixes in that range, and the match is done locally. The request asks for padding (`Add-Padding: true`), so the size of the answer does not reveal the range either. Neither the password nor its full hash is sent or logged.
- **Fail-open.** If the service cannot be reached, answers with an error or takes longer than 3 seconds, the password is **accepted** and the server logs a warning (`Pwned Passwords lookup failed`). The other policy rules still apply. This is deliberate: failing closed would let an outage of a third-party service block every registration and password reset in the realm. If you need the check enforced at all times, watch for that warning.
- The server needs outbound HTTPS to `api.pwnedpasswords.com`, or to a self-hosted mirror set with [`PWNED_PASSWORDS_API_URL`](./environment-variables.md#breached-passwords). The request goes through the same SSRF-safe client as webhooks, and redirects are not followed.
- The check is only made for a password that passes the other rules, and only when a password is set: existing passwords are not checked at sign-in.

```bash
curl -X PATCH http://localhost:3000/admin/realms/{realm} \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "passwordMinLength": 12,
    "passwordRequireDigits": true,
    "passwordRequireUppercase": true,
    "passwordRequireSpecialChars": true
  }'
```

---

## MFA Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `mfaRequired` | boolean | `false` | Every user must have a second factor; users without one enrol at sign-in |
| `smsMfaEnabled` | boolean | `false` | Text-message codes as a second factor (needs an SMS provider) |
| `otpLength` | integer | `6` | Length of texted codes |
| `otpExpirySeconds` | integer | `300` | Lifetime of a texted code |

Authenticator-app (TOTP) codes are fixed at SHA-1, 6 digits and a 30-second step; they are not configurable. Users get 10 one-time recovery codes with their first factor. See the [MFA guide](../guides/mfa.mdx).

### API Endpoints

```
GET    /admin/realms/{realm}/users/{userId}/mfa/status
DELETE /admin/realms/{realm}/users/{userId}/mfa          # all factors (asks for admin MFA step-up)
DELETE /admin/realms/{realm}/users/{userId}/mfa/totp
DELETE /admin/realms/{realm}/users/{userId}/mfa/sms
PUT    /admin/realms/{realm}/users/{userId}/reset-password
```

---

## Brute Force Protection

Brute-force protection locks an account for a while after repeated failed sign-ins. It is **on for realms created since 0.10.0**; realms created earlier keep their setting. The trade-offs behind the defaults are explained in [Secure defaults](../security/secure-defaults.md#brute-force-protection).

### Protection Settings

| Option | Type | Default (new realms) | Description |
|--------|------|---------|-------------|
| `bruteForceEnabled` | boolean | `true` | Turn the lockout on or off |
| `maxLoginFailures` | integer | `10` | Failures within `failureResetTime` that lock the account |
| `failureResetTime` | integer | `900` | Window, in seconds, in which failures are counted |
| `lockoutDuration` | integer | `300` | How long, in seconds, the account stays locked |
| `permanentLockoutAfter` | integer | `0` | Lockouts after which the account is disabled for good. `0` = never. Anyone who knows a username can trigger it, so leave it at `0` unless you accept that. |
| `ipLockoutEnabled` | boolean | `true` | Per-IP lockout, see below. Realms created before 0.17.0 have it off. |
| `ipLockoutMaxFailures` | integer | `50` | Failed sign-ins from one IP, for any usernames, within `ipLockoutWindow` that block the IP |
| `ipLockoutWindow` | integer | `900` | Window, in seconds, in which an IP's failures are counted (at most `43200`) |
| `ipLockoutDuration` | integer | `900` | How long, in seconds, sign-in from the IP stays blocked (at most `43200`) |

### Lockout Behavior

1. When `maxLoginFailures` failures fall within `failureResetTime`, the account is locked for `lockoutDuration`.
2. While it is locked, sign-in is refused before the password is checked, with the same answer for a right and a wrong password.
3. The lock ends by itself. Failures stay counted for the rest of the window, so a wrong password right after the lock locks it again (progressive lockout).
4. A successful sign-in clears the failures.
5. A locked account cannot sign in with a passkey either (the **Sign in with a passkey** button, passkey autofill, or a passkey step in a custom authentication flow): once the passkey is verified, the sign-in is refused with the same "Account is temporarily locked" answer, before it counts as a use of the passkey (since 0.19.0).

### Per-IP lockout

The account lockout does not stop password spraying: one client trying a common password against many usernames, a few guesses each. The per-IP lockout counts the failed sign-ins of each client IP across all usernames of the realm, unknown usernames included:

1. When `ipLockoutMaxFailures` failures from one IP fall within `ipLockoutWindow`, sign-in from that IP is refused for `ipLockoutDuration`, on the login page (password and passkey sign-in, custom authentication flows included), device approval and (for `master`) the admin console.
2. A blocked attempt gets the same "Invalid credentials" answer as any failed sign-in, before the username or password is looked at, so the block reveals nothing about accounts. It is not counted, so it does not extend the block.
3. No account is locked. The cost is that everyone signing in from the blocked IP, for example behind one office NAT, is refused until the block ends. Raise `ipLockoutMaxFailures` for realms with many users behind one address, or turn the lockout off.
4. The client IP is the one used for the rate limits: `X-Forwarded-For` counts only from a trusted proxy (`TRUSTED_PROXIES`).
5. It is part of brute-force protection: with `bruteForceEnabled` off it is off too. The failures are kept in the database with the account failures, so all replicas share them.
6. Each block is written to the server log at `warn` level (`Sign-in from IP … blocked until …`).
7. An admin can lift a block early: on the realm dashboard (**Blocked IP Addresses**, **Unblock**) or with the API below. Like unlocking a user, it needs a second factor checked in the last 15 minutes and refuses the admin API key. The IP's failures so far stop counting for it (they still count for their accounts' own lockout); new failures count from zero. The unblock is logged at `warn` and recorded as an admin event.

### API Endpoints

```
PATCH /admin/realms/{realm}                                   # change the settings
GET   /admin/realms/{realm}/brute-force/locked-users          # list locked users
POST  /admin/realms/{realm}/brute-force/users/{userId}/unlock # unlock (asks for MFA step-up)
GET   /admin/realms/{realm}/brute-force/blocked-ips           # list IPs blocked by the per-IP lockout
POST  /admin/realms/{realm}/brute-force/blocked-ips/{ip}/unblock # lift a block (asks for MFA step-up; URL-encode an IPv6 address)
```

---

## Event Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `eventsEnabled` | boolean | `true` for new realms | Record sign-in events (realms created before 0.10.0 keep their setting) |
| `adminEventsEnabled` | boolean | `true` | Record admin changes |
| `loginEventRetentionDays` | integer | `30` | Days sign-in events are kept |
| `adminEventRetentionDays` | integer | `90` | Days admin events are kept. Retention deletes the oldest part of the [hash chain](../guides/audit-trail.mdx) and keeps its last hash, so the rest still verifies |

Recorded sign-in events include `LOGIN`, `LOGIN_ERROR`, `LOGOUT`, `REGISTER`, `REFRESH_TOKEN`, `CODE_TO_TOKEN`, `CLIENT_LOGIN` and the MFA events. Each can also go to a [webhook](../guides/webhooks.mdx). Failed sign-ins record the submitted username or email in `details.username`, trimmed to 255 characters, and set `userId` when the identifier resolves in the realm.

### API Endpoints

```
GET /admin/realms/{realm}/events
GET /admin/realms/{realm}/events/login/export
GET /admin/realms/{realm}/admin-events
GET /admin/realms/{realm}/admin-events/verify
GET /admin/realms/{realm}/events/admin/export
```

Admin event lists and exports include `actorName` alongside `adminUserId`. Admin events are tamper-evident since 0.23.0: each is chained to the one before it by a SHA-256 hash, and `GET .../admin-events/verify` reports the first event that was changed, deleted or reordered. See [Audit trail](../guides/audit-trail.mdx).

---

## Signing Key Rotation

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `signingKeyRotationDays` | integer | `90` for new realms | Rotate the realm signing key every this many days; `0` turns scheduled rotation off. Realms created before 0.23.0 keep `0` |
| `signingKeyPrePublishHours` | integer | `24` | The next key is in the JWKS and SAML metadata this long before it signs. Shorter than the rotation period |
| `signingKeyRetainDays` | integer | `0` (automatic) | Days a replaced key stays published. Never less than one day more than the longest token and session lifetime of the realm (31 days with the defaults) |

See the [key rotation guide](../guides/key-rotation.mdx).

---

## Client Scopes

### Standard Scopes

| Scope | Claims |
|-------|--------|
| `openid` | `sub` |
| `profile` | `name`, `family_name`, `given_name`, `preferred_username`, `updated_at` |
| `email` | `email`, `email_verified` |
| `roles` | `realm_access`, `resource_access` in the access token by default |
| `offline_access` | none; requests an offline refresh token |
| `groups` | Direct group names in `groups` when the client requests this optional scope |

### Client Scope Management

```bash
# Get all client scopes
curl http://localhost:3000/admin/realms/{realm}/client-scopes \
  -H "Authorization: Bearer $TOKEN"
```

### Protocol Mappers

See [Roles and groups in tokens](../guides/roles-and-groups-in-tokens.mdx) for all mapper types, their required settings and how to add a flat role list or the access token's `acr` and `amr` to UserInfo.

A client scope's protocol mappers add claims when the scope is granted. Each mapper says, in its `config`, where its claims go, with Keycloak's switch names:

| `config` key | Output |
|--------------|--------|
| `access.token.claim` | The access token |
| `id.token.claim` | The ID token |
| `userinfo.token.claim` | The UserInfo response |
| `introspection.token.claim` | The token introspection response; read by the group membership mapper only (see [Groups claim](#groups-claim)) |

A switch is `true` or `false` (a boolean or the string, as in a Keycloak export); any other value is refused with `400`. A mapper added through the API gets `"true"` for each switch it leaves out, as the Keycloak admin console does. Updating a mapper's `config` keeps the stored switches the new config leaves out.

A mapper stored before 0.18.0 has no switches and keeps what it did then: its claims go to the access token only. As in Keycloak, a missing `userinfo.token.claim` follows `id.token.claim`, and a missing `introspection.token.claim` is on. The built-in mappers of a new realm go to all three, except `realm roles`, which goes to the access token only.

In the admin console (**Client Scopes**, a scope, **Protocol Mappers**), the switches are the checkboxes **Add to access token**, **Add to ID token** and **Add to userinfo**, all on for a new mapper; the rest of the config stays a JSON field. The mapper list shows where each mapper's claims go, read as above, and **Edit** changes a mapper's name, switches and config.

```bash
# Add a hardcoded claim to the ID token and UserInfo, not the access token
curl -X POST http://localhost:3000/admin/realms/{realm}/client-scopes/{scopeId}/protocol-mappers \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "tenant", "mapperType": "oidc-hardcoded-claim-mapper",
       "config": {"claim.name": "tenant", "claim.value": "acme",
                  "access.token.claim": "false"}}'
```

A mapper never sets a claim only the server decides (`iss`, `sub`, `aud`, `azp`, `exp`, `iat`, `nbf`, `jti`, `scope`, `typ`, `sid`, `acr`, `amr`, `auth_time`, `nonce`, `at_hash`, `c_hash`, `s_hash`, `cnf`): in any of the three outputs such a claim keeps the server's value, or stays absent. A mapper that fails is left out of that token or response and logged as a warning naming the mapper, its type, the client and the realm (never a claim value); the rest of the token is issued as usual.

The ID token lives as long as the access token (the realm's `accessTokenLifespan`), as in Keycloak.

#### Groups claim

Keycloak's group membership mapper (`oidc-group-membership-mapper`) puts the user's groups in a claim, as a list. Its `config`, with Keycloak's names:

| `config` key | Meaning |
|--------------|---------|
| `claim.name` | The claim's name. Default `groups`. |
| `full.path` | `"true"`: each group's path from its top group, such as `/engineering/backend`. `"false"` or left out: the group's name, `backend`. The admin console starts a new mapper with `"true"`, as Keycloak's does. |
| `access.token.claim`, `id.token.claim`, `userinfo.token.claim` | Where the claim goes, as for every mapper (above). |
| `introspection.token.claim` | Whether the introspection response (`POST .../token/introspect`) has the claim too. On when left out, as in Keycloak. It is read when the token is introspected, so it shows the user's groups at that time, even with `access.token.claim` off. |

Only the groups the user is a direct member of are listed, as in Keycloak: a member of `/engineering/backend` gets `["/engineering/backend"]`, not `/engineering` as well. (The roles of a parent group still reach the member's `realm_access` and `resource_access`.) The list is sorted. A user in no group gets no claim, not an empty list. The tokens show the groups at the time they are issued, so a token issued before a membership change keeps the old list until it is refreshed.

The optional built-in `groups` scope uses group names (`full.path` is off) in the access token, ID token and UserInfo. Clients created through the admin API can request `scope=openid groups`. On upgrade, [assign the scope to existing clients](../guides/roles-and-groups-in-tokens.mdx#request-group-membership) as needed. An existing scope named `groups` keeps its own settings and assignments. Realm export and import keep the mapper, and the [Keycloak importer](../migration/keycloak.mdx) imports the group membership mappers of the client scopes it creates.

```bash
# A separate client scope for applications that need full paths
SCOPE_ID=$(curl -s -X POST http://localhost:3000/admin/realms/{realm}/client-scopes \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "group-paths", "description": "Group paths"}' | jq -r .id)
curl -X POST http://localhost:3000/admin/realms/{realm}/client-scopes/$SCOPE_ID/protocol-mappers \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "group paths", "mapperType": "oidc-group-membership-mapper",
       "config": {"claim.name": "group_paths", "full.path": "true"}}'
curl -X POST http://localhost:3000/admin/realms/{realm}/clients/{clientId}/optional-client-scopes \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "{\"clientScopeId\": \"$SCOPE_ID\"}"
```

**Token size.** Every group adds its name or path to each output the mapper goes to. A user in hundreds of groups can make the access token and the ID token several kilobytes long, and tokens travel in headers and cookies that proxies and browsers limit (often 8 KB per header). When users have many groups: put the claim in UserInfo or introspection only (`access.token.claim` and `id.token.claim` `"false"`), turn `full.path` off, assign the scope as optional so only the clients that need it ask for it, or give the clients roles through the groups' role mappings and read `realm_access` instead.

### Scope-to-Client Assignment

```
GET    /admin/realms/{realm}/clients/{clientId}/default-client-scopes
POST   /admin/realms/{realm}/clients/{clientId}/default-client-scopes             # scope in the body
DELETE /admin/realms/{realm}/clients/{clientId}/default-client-scopes/{scopeId}
```

---

## Role Configuration

Idenplane creates no default roles in a realm. A role has a `name` and a `description`. A realm or client role can be **composite**: it contains other realm and client roles, which whoever holds it holds too, transitively (in tokens, userinfo, introspection and authorization policies). A change that would make a role contain itself is refused with `400`.

```bash
# Create realm role
curl -X POST http://localhost:3000/admin/realms/{realm}/roles \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "admin",
    "description": "Administrator role"
  }'

# Assign it to a user
curl -X POST http://localhost:3000/admin/realms/{realm}/users/{userId}/role-mappings/realm \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"roleNames": ["admin"]}'

# Make it composite: admin now also grants viewer and a client role
curl -X POST http://localhost:3000/admin/realms/{realm}/roles/admin/composites \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"realmRoles": ["viewer"], "clientRoles": [{"clientId": "billing-api", "roles": ["invoice:read"]}]}'

# Every role a user holds (direct, through groups, through composites)
curl http://localhost:3000/admin/realms/{realm}/users/{userId}/role-mappings/effective \
  -H "Authorization: Bearer $TOKEN"
```

Client roles have the same `composites` endpoints under `/admin/realms/{realm}/clients/{clientId}/roles/{role}/composites`. Groups take client roles with `/admin/realms/{realm}/groups/{groupId}/role-mappings/clients/{clientId}`.

---

## User Federation

### LDAP Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `name` | string | — | Provider name |
| `providerType` | string | `ldap` | Provider type |
| `enabled` | boolean | `true` | Provider is active |
| `priority` | integer | `0` | Provider priority |
| `connectionUrl` | string | — | `ldap://` or `ldaps://` URL |
| `startTls` | boolean | `false` | Upgrade an `ldap://` connection with STARTTLS |
| `connectionTimeout` | integer | `5000` | Milliseconds |
| `bindDn` | string | — | Service account DN |
| `bindCredential` | string | — | Service account password (encrypted at rest) |
| `usersDn` | string | — | Base DN for user searches |
| `userObjectClass` | string | `inetOrgPerson` | Object class of user entries |
| `usernameLdapAttr` | string | `uid` | LDAP attribute for username |
| `rdnLdapAttr` | string | `uid` | RDN LDAP attribute |
| `uuidLdapAttr` | string | `entryUUID` | The entry's stable id, stored on the linked user: `entryUUID` (OpenLDAP and most servers), `objectGUID` (Active Directory; the binary value is read as the usual GUID string, as Keycloak shows it) or `nsuniqueid` (389 / Red Hat Directory Server). See [Renamed entries](#renamed-ldap-entries) |
| `searchFilter` | string | — | Extra LDAP filter |
| `syncMode` | string | `on_demand` | `on_demand` (only when an admin runs a sync), `full` (a full sync every `syncPeriod`) or `changed` (every `syncPeriod`, the entries created or modified since the last successful sync) |
| `syncPeriod` | integer | `3600` | Seconds between scheduled syncs (at least 60) |
| `removeMissing` | string | `disable` | What a full sync does with linked users LDAP no longer returns: `disable` (never deletes) or `ignore`. Providers created before 0.21.0 have `ignore` |
| `pageSize` | integer | `500` | Page size of the LDAP paged results control (RFC 2696), 1 to 10000 |
| `importEnabled` | boolean | `true` | Import users into Idenplane (sync and first sign-in) |
| `editMode` | string | `READ_ONLY` | `READ_ONLY`: Idenplane never writes to LDAP. `WRITABLE`: profile, password, email and group membership changes of linked users are written to LDAP; see [Writable providers](#writable-ldap-providers). `WRITABLE` needs `ldaps://` or `startTls` |
| `syncRegistrations` | boolean | `false` | With `WRITABLE` only: users created in the realm get an LDAP entry, deleting a linked user deletes it, and a username change renames it (Keycloak's "Sync Registrations"); see [Sync registrations](#sync-registrations) |

### Renamed LDAP entries

Every linked user keeps the UUID of their entry (`uuidLdapAttr`). A sync and a sign-in find the user by that UUID first, then by username, so an entry whose DN or username changed in LDAP keeps its user: the local username follows the directory's (unless another user already has it; the sync log says so). A user of the same username linked to a *different* entry (the name was given to someone new) is never taken over: the new entry is skipped, and a full sync with `removeMissing: disable` disables the old user. Users linked before 0.25.0 get their UUID stored at the next sync or sign-in.

### Active Directory account status

During sync and sign-in, Idenplane reads Active Directory's `ACCOUNTDISABLE` flag. When Active Directory disables a linked account, Idenplane disables it locally and revokes its browser sessions, OAuth sessions and refresh tokens. It restores accounts it disabled when Active Directory enables them. An explicit local deactivation takes precedence over that restoration. A temporary Active Directory lockout is handled by the directory's password bind and leaves local sessions in place.

### Writable LDAP providers

With `editMode: WRITABLE`, changes to a linked user are written to LDAP **first**, as the provider's bind DN, and made in Idenplane only when LDAP accepted them. When LDAP refuses or cannot be reached, nothing changes: the admin API answers `502` with the LDAP error, the account and password-reset pages say the change could not be saved.

- **Profile**: the attributes a `user-attribute-ldap-mapper` maps (`email`, `firstName`, `lastName`, custom attributes), changed through the admin API (`PUT /users/{id}`, `PUT /users/{id}/attributes`), the account page or SCIM (`PUT`/`PATCH /Users/{id}`: the name and email, and the custom attributes a SCIM attribute mapping sets). A cleared value removes the LDAP attribute; when LDAP refuses (removing a required `sn`, say), SCIM answers `502` and nothing changes. Only values that changed are sent. Unmapped fields stay local.
- **Password**: the admin's reset (`PUT /users/{id}/reset-password`), the user's change on the account page (the current password is checked with a bind as the user) and the reset by email link. The realm's password policy applies first. The password is set in LDAP only, never stored in Idenplane: on Active Directory as `unicodePwd` (AD accepts it only over TLS), elsewhere with the password modify extended operation (RFC 3062) when the server offers it, so the server hashes it by its own policy, else as `userPassword`. The user's sessions end, as for any password reset.
- **Email address** in the account console: the user confirms the change with their directory password, and the confirmed address (from the link in the email) is written to the mapped attribute (`mail`) before it is kept. If LDAP refuses, the address stays as it was and the user asks again. Users of a `READ_ONLY` provider still cannot change it.
- **Password through SCIM**: a SCIM `password` (create, `PUT` or `PATCH`) for a linked user is set in LDAP like an admin reset. A password the directory already accepts for the user (checked with a bind) is left alone.
- **Group memberships**: adding a linked user to, or removing them from, a group a group mapper reads (`PUT`/`DELETE /users/{id}/groups/{groupId}`, the admin console, and SCIM: `POST`, `PUT` and `PATCH /Groups/{id}` member changes) changes the group's membership attribute in LDAP first: the user's DN in `member`/`uniqueMember`, or their username in `memberUid` with `membershipAttrType: UID`; with `retrieveStrategy: memberOf`, the group's `member` (the directory keeps `memberOf`). A `groupOfNames` or `groupOfUniqueNames` that loses its last member gets Keycloak's placeholder member `cn=empty-membership-placeholder`, which the next member replaces. A group no mapper reads stays local. A SCIM request that changes several members writes them one by one; when LDAP refuses one, those already written are taken back and the request fails with `502`, with no member changed. LDAP knows the group by its current name, so a SCIM request that renames the group writes the members under the old one.
- **Profile set at a sign-in through an identity provider**: the name and email `syncUserProfile` refreshes, and the values the provider's [attribute mappers](../guides/identity-provider-mappers.mdx) set (`firstName`, `lastName`, custom attributes) or take back (a `FORCE` mapper whose claim is gone). The values the sign-in changes, and a `user-attribute-ldap-mapper` maps, are written to LDAP in one modify before anything changes here; values equal to the stored ones are not sent, so a sign-in that changes nothing does not write to LDAP. When LDAP refuses or cannot be reached, the sign-in fails with the "could not be saved in your organization's directory" message (`502`) and nothing changes (no profile value, role or group), as for a brokered user's first sign-in; the server log has the LDAP error. When that sign-in is the one that linked the account (by email, or from the account console) or created it, the link is removed again (a new account is deleted, with its entry), so the next sign-in is again a first one and `IMPORT` mappers apply.
- Writes are refused over plain `ldap://` without `startTls`, both when the provider is saved and when a write is attempted.
- The bind DN needs write access to those attributes, the password (`userPassword` or `unicodePwd`) and the groups' membership attribute. Password history is the directory's own policy; Idenplane keeps none for these users.

Not written back: a username change confirmed by email (the username of a federated user does not follow its email).

#### Sync registrations

`syncRegistrations: true` (off by default, and only with `WRITABLE`) is Keycloak's "Sync Registrations": the provider also creates, deletes and renames entries.

- **Create**: a user created through the admin API, self-registration (the sign-up page and `POST /realms/{realm}/registration/register`), SCIM, or a first sign-in through an identity provider (the brokered user Idenplane creates) first gets an entry `{rdnLdapAttr}={username},{usersDn}`, with `objectClass` (`userObjectClass` and its superclasses, plus the classes `searchFilter` names), the username, the mapped attributes, `cn` (the full name, else the username) and `sn` (the last name, else a single space, which reads back as no last name), and the password. The user is linked to it by its UUID and keeps no password in Idenplane. A name the directory already has is refused (`409`, or a message on the sign-up page and the identity provider's sign-in error page); if LDAP refuses, the user is not created. On Active Directory the account is created disabled (`userAccountControl` 546) and enabled (512) once the password is set. A brokered user's entry is created without a password. On Active Directory, the account must be enabled in the directory before it can sign in. With several such providers, the first by `priority` gets new users.
- **Delete**: deleting a linked user (admin API, a rejected registration, a scheduled account deletion) deletes the entry first; when LDAP refuses, the user is kept (a scheduled deletion is retried).
- **Rename**: a SCIM `userName` change renames the entry first: a modify DN when the username attribute is the RDN, else a change of that attribute.

Creating users needs the bind DN's right to add entries under `usersDn`, deleting them the right to delete.

### Scheduled and manual LDAP syncs

Every minute the elected leader checks providers set to `full` or `changed`. The realm, provider and user import must all be enabled. With `LEADER_ELECTION=off`, every instance checks.

A provider is due if it has never run or if `syncPeriod` seconds have passed since the last attempt finished, even if it failed. The scheduler checks again as it takes the provider's database lock, so two leaders cannot run the same due sync.

Manual and scheduled syncs share that lock. The owner updates `syncStartedAt` every five minutes to renew the lock. If the process dies, another instance can take over one hour after the last renewal or, if there was none, one hour after the sync started. Only the owner can record the result and release the lock.

Run a sync now with `POST /admin/realms/{realm}/user-federation/{id}/sync` (`?mode=changed` for a changed-users sync). If the provider is already locked, the request returns `409`. A connection, bind or search failure returns `502` with the LDAP error.

The provider page shows **Last attempt** (`lastSyncAt`, when the latest attempt finished) and **Last successful sync** (`lastSuccessfulSyncAt`, when the most recent successful run started). The admin API returns `null` for each until there is a corresponding result. A failure leaves the successful timestamp unchanged, so the next changed-users sync still covers changes made during and since that successful run.

A sync sends the same webhook events as the admin API for what it changes (`user.created`, `user.updated`, also for a user it disables, `group.created`, `group.member_added`, `group.member_removed`), queued in the webhook outbox a page of users at a time, with `resourceType` `USER_FEDERATION` and `adminUserId` `system:ldap-sync` for a scheduled sync. Like the admin API's, they are sent only while the realm records admin events.

### LDAP Mappers

Mappers (`/admin/realms/{realm}/user-federation/{id}/mappers`) say what a sync and a first sign-in copy from LDAP. A new provider gets three: `mail` to `email`, `givenName` to `firstName` and `sn` to `lastName`.

| `mapperType` | Fields | Description |
|--------|------|-------------|
| `user-attribute-ldap-mapper` | `ldapAttribute`, `userAttribute` | Copies an LDAP attribute (its first value) to `email`, `firstName`, `lastName` or a custom attribute of the realm. A value removed in LDAP is removed from the user |
| `group-ldap-mapper` | `ldapAttribute` (the membership attribute), `config` | Syncs the groups under `config.groupsDn` into realm groups of the same name (an existing group of that name is used), and the provider's users' memberships in them. `config`: `groupsDn` (required), `groupObjectClass` (`groupOfNames`), `groupNameLdapAttr` (`cn`), `groupsFilter`, `retrieveStrategy` (`member`: from the groups' `member`, `uniqueMember` or `memberUid`; `memberOf`: from the users' `memberOf`), `membershipAttrType` (`DN`, or `UID` for `memberUid`), `nestedGroups` (`false`; see below) |

With `nestedGroups: true`, a member of a group that is itself a member of another group is made a member of both (Keycloak's recursive strategy). On Active Directory (detected from the root DSE) the members of each group are read with `LDAP_MATCHING_RULE_IN_CHAIN` (`memberOf:1.2.840.113556.1.4.1941:=`), so intermediate groups anywhere in the directory count. On other servers the nesting is followed among the groups the mapper reads (under `groupsDn`): with `member`, a member DN that is one of those groups; with `memberOf`, a group's own `memberOf`. At most 20 levels are followed and a cycle is ignored. `nestedGroups` needs DN membership (not `memberUid`).

For Active Directory with `retrieveStrategy: member`, Idenplane reads all membership ranges for groups that exceed the directory's per-response limit. If a range is incomplete or the search fails, the sync logs the error and keeps the memberships covered by that search.

Groups are synced as a flat list, and a group deleted in LDAP is left in the realm with its members. Memberships in groups the directory does not have are not touched.

Kerberos is not supported.

---

## Webhook Configuration

### Webhook Settings

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `url` | string | — | Webhook endpoint URL |
| `eventTypes` | string[] | — | Events to send (required; `events` is accepted as an alias) |
| `secret` | string | — | HMAC signing secret, at least 8 characters |
| `description` | string | — | Description |
| `enabled` | boolean | `true` | Enable/disable webhook |

Event names are lowercase and prefixed, for example `user.login`, `user.login_error`, `user.registered`; the full list is in the [Webhooks guide](../guides/webhooks.mdx). Retries follow a fixed schedule.

### Registering Webhooks

```bash
curl -X POST http://localhost:3000/admin/realms/{realm}/webhooks \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://example.com/webhooks/idenplane",
    "eventTypes": ["user.login", "user.logout", "user.registered"],
    "secret": "example-webhook-secret",
    "enabled": true
  }'
```

### Verifying Webhooks

Idenplane signs each delivery with HMAC-SHA256 over the send time and the body, in `X-Idenplane-Signature: t=<unix seconds>,v1=<hex>`, so a receiver can refuse a replayed message. The older body-only `X-Webhook-Signature: sha256=<hex>` (with an unsigned `X-Webhook-Timestamp`) is still sent and is deprecated. The [Webhooks guide](../guides/webhooks.mdx) shows exactly what is signed and how to verify it.

---

## Default Values Reference

The defaults of a new realm:

```typescript
const defaultRealmConfig = {
  // Security
  registrationAllowed: true,
  bruteForceEnabled: true, // new realms since 0.10.0
  mfaRequired: false,

  // Sessions & Tokens (seconds)
  accessTokenLifespan: 300,
  refreshTokenLifespan: 1800,
  offlineTokenLifespan: 2592000,
  maxSessionsPerUser: 10,
  ssoSessionIdleTimeout: 0, // off; since 0.12.0
  ssoSessionMaxLifespanRememberMe: 2592000, // "remember me": 30 days; 0 = off; since 0.17.0
  ssoSessionIdleTimeoutRememberMe: 0, // 0 = ssoSessionIdleTimeout applies; since 0.17.0

  // Password policy
  passwordMinLength: 8,

  // Brute Force (new realms since 0.10.0)
  maxLoginFailures: 10,
  failureResetTime: 900,
  lockoutDuration: 300,
  permanentLockoutAfter: 0,

  // Events
  eventsEnabled: true, // new realms since 0.10.0
  adminEventsEnabled: true,
  loginEventRetentionDays: 30,
  adminEventRetentionDays: 90,

  // Signing key rotation (new realms since 0.23.0)
  signingKeyRotationDays: 90, // 0 = by hand only
  signingKeyPrePublishHours: 24,
  signingKeyRetainDays: 0, // 0 = automatic, from the realm's lifetimes

  // Themes
  loginTheme: 'idenplane',
  accountTheme: 'idenplane',
  emailTheme: 'idenplane',
};
```

---

## Next Steps

<div style={{display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '1rem', marginTop: '2rem'}}>

[**Environment Variables**](/configuration/environment-variables)
Environment-based configuration reference

[**Admin API**](/api/realms)
Manage realms programmatically

[**Deployment**](/deployment/docker)
Deploy with Docker Compose

</div>

---

<p align="center">
  <a href="https://idenplane.com">idenplane.com</a> &middot;
  <a href="https://github.com/idenplane/idenplane">GitHub</a> &middot;
  <a href="https://discord.gg/idenplane">Discord</a>
</p>