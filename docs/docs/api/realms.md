---
id: realms
title: Realms API
description: Realm administration endpoints for Idenplane
---

# Realms API

The Realms API provides endpoints for managing realms (multi-tenancy units) and realm-level configuration. Realms are isolated namespaces for users, clients, and configuration.

## Base URL

```
/admin/realms
```

## Authentication

Most realm endpoints require super-admin role access:

```bash
-H "x-admin-api-key: your-api-key-here"
```

Admins with the `super-admin` role (and the admin API key) can manage all realms. A realm admin can list and read the realms assigned to them; creating, updating, deleting and importing realms needs `super-admin`.

## List Realms

```
GET /admin/realms
```

Returns the realms the caller may read, as a JSON array.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
[
  {
    "id": "realm-uuid-123",
    "name": "master",
    "displayName": "Master Realm",
    "enabled": true,
    "registrationAllowed": true,
    "accessTokenLifespan": 300,
    "refreshTokenLifespan": 1800,
    "offlineTokenLifespan": 2592000,
    "...": "...",
    "createdAt": "2023-01-01T00:00:00Z",
    "updatedAt": "2024-01-01T00:00:00Z"
  }
]
```

Each entry carries all realm settings except secrets; the example is shortened.

## Create Realm

```
POST /admin/realms
```

Creates a new realm. Requires `super-admin` role.

### Request Body

| Field | Type | Required | Description |
|-------|------|---------|-------------|
| `name` | string | Yes | Unique realm name (lowercase, no spaces) |
| `displayName` | string | No | Human-readable name |
| `enabled` | boolean | No | Enable realm (default: true) |
| `registrationAllowed` | boolean | No | Allow user self-registration (default: **true**) |
| `captchaEnabled` | boolean | No | Require a CAPTCHA for self-registration. When `true`, `captchaProvider` and that provider's site key and secret key are required (`400` otherwise); the secret may instead come from `RECAPTCHA_SECRET_KEY` / `HCAPTCHA_SECRET_KEY`. See [Self-Registration and CAPTCHA](/guides/registration-captcha) |
| `captchaProvider` | string | No | `recaptcha` (reCAPTCHA v3) or `hcaptcha` |
| `recaptchaSiteKey`, `recaptchaSecretKey` | string | No | reCAPTCHA v3 keys (the secret is encrypted at rest) |
| `hcaptchaSiteKey`, `hcaptchaSecretKey` | string | No | hCaptcha keys (the secret is encrypted at rest) |
| `captchaScoreThreshold` | number | No | Lowest reCAPTCHA v3 score accepted, 0 to 1 (default `0.5`) |
| `captchaOnLogin` | boolean | No | Ask for the CAPTCHA on the hosted sign-in page once the client IP or the account has `captchaLoginAfterFailures` failed sign-ins within `failureResetTime`. Needs a complete provider, like `captchaEnabled`. Default: on when the realm is created with a complete provider, off otherwise. See [CAPTCHA on sign-in](/guides/registration-captcha#captcha-on-sign-in) |
| `captchaLoginAfterFailures` | integer | No | Failed sign-ins before the sign-in page asks for the CAPTCHA, 1 to 100 (default `3`) |
| `captchaOnResetPassword` | boolean | No | Ask for the CAPTCHA on every use of the hosted forgot-password page (default `false`). Needs a complete provider |
| `passwordMinLength` | integer | No | Minimum password length (default `8`) |
| `passwordRequireUppercase`, `passwordRequireLowercase`, `passwordRequireDigits`, `passwordRequireSpecialChars` | boolean | No | Character class requirements (default `false`) |
| `passwordHistoryCount` | integer | No | Recent passwords that cannot be reused (default `0`). The current password always counts, including a password imported from another IdP; see [Password history](#password-history) |
| `passwordMaxAgeDays` | integer | No | Password expiry in days (default `0`, never) |
| `passwordBreachCheck` | boolean | No | Refuse a new password found in the Pwned Passwords breach list (default `false`). Only a 5-character SHA-1 prefix is sent; when the service cannot be reached the password is accepted. See [Breached passwords](../configuration/options.md#breached-passwords) |
| `passwordBreachMinCount` | integer | No | Times a password must appear in the list to be refused (default `1`) |
| `accessTokenLifespan` | integer | No | Access token lifetime in seconds (default `300`) |
| `refreshTokenLifespan` | integer | No | Refresh token lifetime in seconds (default `1800`) |
| `offlineTokenLifespan` | integer | No | Lifetime of an offline session and its `offline_access` refresh tokens, counted from sign-in (default `2592000`, 30 days). There is no separate offline idle timeout. |
| `maxSessionsPerUser` | integer | No | Concurrent sessions per user (default `10`, `0` = no limit). The oldest is ended when a new one would go over. Offline sessions don't count and are never ended by it. |
| `ssoSessionIdleTimeout` | integer | No | Idle timeout in seconds (default `0`, off). A browser SSO session not used for this long ends, and a normal refresh token not used for this long expires; offline tokens are not affected. `0` or at least `60`; make it longer than `accessTokenLifespan`. See [Idle timeout](../configuration/options.md#idle-timeout). |
| `ssoSessionMaxLifespanRememberMe` | integer | No | Lifetime in seconds of a browser SSO session created with "remember me", and of its cookie (default `2592000`, 30 days). Never less than `refreshTokenLifespan`. `0` turns remember-me off; at most `31536000`. OAuth sessions are not affected. See [Remember me](../configuration/options.md#remember-me). |
| `ssoSessionIdleTimeoutRememberMe` | integer | No | Idle timeout in seconds of a remembered browser SSO session (default `0`: `ssoSessionIdleTimeout` applies). `0` or `60` to `31536000`. Refresh tokens are not affected. |
| `signingKeyRotationDays` | integer | No | Rotate the signing key every this many days (default `90` for a new realm; `0` = scheduled rotation off). `0` to `3650`. See [Scheduled rotation](#scheduled-rotation). |
| `signingKeyPrePublishHours` | integer | No | Hours the next key is published before it signs (default `24`). `0` to `720`, and shorter than the rotation period. |
| `signingKeyRetainDays` | integer | No | Days a replaced key stays published before it is retired (default `0` = automatic, from the realm's lifetimes). `0` to `3650`; never less than the automatic minimum. |
| `clientRegistrationEnabled` | boolean | No | Dynamic client registration (RFC 7591/7592) at `/realms/{realm}/clients-registrations/openid-connect` (default `false`). See [Dynamic client registration](../guides/dynamic-client-registration.mdx). |
| `clientRegistrationOpen` | boolean | No | Registration without an initial access token (default `false`). |
| `clientRegistrationGrantTypes` | string[] | No | Grant types a registered client may ask for: `authorization_code`, `refresh_token`, `client_credentials`, `urn:ietf:params:oauth:grant-type:device_code` (default `authorization_code`, `refresh_token`). |
| `clientRegistrationRedirectHosts` | string[] | No | Hosts a registered client's redirect URIs may use (`app.example.com`, or `*.example.com` for its subdomains). Empty (the default): no redirect URIs. |
| `clientRegistrationScopes` | string[] | No | Realm client scopes a registered client may ask for, besides the built-in ones (default none). |
| `clientRegistrationAuthMethods` | string[] | No | Token endpoint auth methods a registered client may use: `private_key_jwt`, `client_secret_basic`, `client_secret_post`, `none` (default `private_key_jwt`, `client_secret_basic`). |
| `bruteForceEnabled` | boolean | No | Temporary lockout after repeated failed sign-ins. Defaults to `true` for a new realm. |
| `maxLoginFailures` | integer | No | Failures within `failureResetTime` that lock the account (default `10`) |
| `lockoutDuration` | integer | No | Lockout length in seconds (default `300`) |
| `failureResetTime` | integer | No | Window in seconds in which failures are counted (default `900`) |
| `permanentLockoutAfter` | integer | No | Lockouts after which the account is disabled; `0` (default) never disables it |
| `ipLockoutEnabled` | boolean | No | Per-IP lockout across usernames, with `bruteForceEnabled`. Defaults to `true` for a new realm. See [Per-IP lockout](../configuration/options.md#per-ip-lockout) |
| `ipLockoutMaxFailures` | integer | No | Failed sign-ins from one IP within `ipLockoutWindow` that block it (default `50`) |
| `ipLockoutWindow` | integer | No | Window in seconds in which an IP's failures are counted (default `900`, at most `43200`) |
| `ipLockoutDuration` | integer | No | How long in seconds sign-in from the IP stays blocked (default `900`, at most `43200`) |
| `orgAdminPortalEnabled` | boolean | No | Let the owners and admins of an organization manage it themselves at `/realms/{realm}/account/organizations`. Defaults to `true` for a new realm; realms created before 0.24.0 have it off. See [Organization admin portal](/guides/organization-admin-portal) |
| `smtpHost`, `smtpPort`, `smtpUser`, `smtpPassword`, `smtpFrom`, `smtpSecure` | | No | SMTP settings (`smtpPort` default `587`). `smtpFrom` is one address, with or without a name: `noreply@example.com` or `Acme <noreply@example.com>` |
| `emailProvider`, `emailProviderConfig` | | No | `smtp`, `resend`, `sendgrid`, `mailgun` or `postmark`, and its settings |
| `themeName`, `loginTheme`, `accountTheme`, `emailTheme`, `theme` | | No | Theme selection and color overrides |

The DTO has more settings (MFA, WebAuthn, SMS, magic links, events, locales, sessions, CAPTCHA above); the server's `/api` lists them all. A field the DTO does not know is rejected with `400`.

### Password history

With `passwordHistoryCount` above `0`, a new password is refused ("Password was used recently") when it matches the user's current password or one of their last `passwordHistoryCount` passwords. It applies to every way a password changes: the account console, the expired-password page, a reset by email (checked before the link is used up, so the user can try another password with the same link) and an admin setting it (`PUT /admin/realms/{realm}/users/{id}/reset-password`, `400`).

The current password counts even when it is not in the stored history: a password imported from Keycloak, Auth0, Authentik or Zitadel, one set while the history was off, or one rehashed at sign-in. When a password is replaced, the old hash is added to the history if it was not there yet, with its algorithm, so an imported password stays refused for the next changes too. Imported hashes are checked in their own format (bcrypt, PBKDF2, and the unlabelled PBKDF2 rows imported before 0.11.0). Before 0.13.0 the imported password was not part of the history, so a migrated user could "change" their password to the same one.

### Request Example

```bash
curl -X POST "http://localhost:3000/admin/realms" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "partner-portal",
    "displayName": "Partner Portal",
    "registrationAllowed": false,
    "passwordMinLength": 10,
    "passwordRequireSpecialChars": true,
    "accessTokenLifespan": 600,
    "bruteForceEnabled": true,
    "maxLoginFailures": 5
  }'
```

### Response

```json
{
  "id": "realm-uuid-789",
  "name": "partner-portal",
  "displayName": "Partner Portal",
  "enabled": true,
  "registrationAllowed": false,
  "accessTokenLifespan": 600,
  "refreshTokenLifespan": 1800,
  "offlineTokenLifespan": 2592000,
  "passwordMinLength": 10,
  "passwordRequireSpecialChars": true,
  "bruteForceEnabled": true,
  "maxLoginFailures": 5,
  "lockoutDuration": 300,
  "failureResetTime": 900,
  "permanentLockoutAfter": 0,
  "...": "...",
  "createdAt": "2024-02-01T10:00:00Z",
  "updatedAt": "2024-02-01T10:00:00Z"
}
```

## Get Realm

```
GET /admin/realms/:realmName
```

Returns a single realm by name.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/partner-portal" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
{
  "id": "realm-uuid-789",
  "name": "partner-portal",
  "displayName": "Partner Portal",
  "enabled": true,
  "registrationAllowed": false,
  "accessTokenLifespan": 600,
  "refreshTokenLifespan": 1800,
  "offlineTokenLifespan": 2592000,
  "passwordMinLength": 10,
  "passwordRequireSpecialChars": true,
  "bruteForceEnabled": true,
  "maxLoginFailures": 5,
  "lockoutDuration": 300,
  "failureResetTime": 900,
  "permanentLockoutAfter": 0,
  "...": "...",
  "createdAt": "2024-02-01T10:00:00Z",
  "updatedAt": "2024-02-01T10:00:00Z"
}
```

## Update Realm

```
PUT /admin/realms/:realmName
```

Updates an existing realm. Requires `super-admin` role. Only the fields you send change: `PUT` and `PATCH` behave the same. The name cannot be changed; sending `name` is rejected with `400`.

### Request Example

```bash
curl -X PUT "http://localhost:3000/admin/realms/partner-portal" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "displayName": "Partner Portal Updated",
    "registrationAllowed": false,
    "passwordMinLength": 12
  }'
```

## Partial Update Realm

```
PATCH /admin/realms/:realmName
```

Partially updates a realm. Only provided fields are modified.

### Request Example

```bash
curl -X PATCH "http://localhost:3000/admin/realms/partner-portal" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "registrationAllowed": true,
    "passwordMinLength": 8
  }'
```

## Delete Realm

```
DELETE /admin/realms/:realmName
```

Permanently deletes a realm and all associated data (users, clients, roles, etc.). Requires `super-admin` role.

:::warning Important
This action is irreversible. Ensure you have exported any important data before deleting a realm.
:::

### Request Example

```bash
curl -X DELETE "http://localhost:3000/admin/realms/partner-portal" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

Returns HTTP 204 No Content on success.

## Export Realm

```
GET /admin/realms/:realmName/export
```

Exports the realm's configuration as JSON (format `version: 2`). Import the file on the same or another Idenplane server with [Import Realm](#import-realm).

### Query Parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| `includeUsers` | false | Include users, their role and group mappings, custom attribute values and organization memberships. Not their passwords or MFA factors: for those, see [Credentials](#credentials). |
| `includeSecrets` | false | Include secrets (see [Secrets](#secrets)). |

### Request Example

```bash
# Configuration only, no secrets
curl "http://localhost:3000/admin/realms/partner-portal/export" \
  -H "x-admin-api-key: your-api-key-here"

# With users, still without secrets
curl "http://localhost:3000/admin/realms/partner-portal/export?includeUsers=true" \
  -H "x-admin-api-key: your-api-key-here"

# Everything, for a full migration
curl "http://localhost:3000/admin/realms/partner-portal/export?includeUsers=true&includeSecrets=true" \
  -H "x-admin-api-key: your-api-key-here"
```

### What is included

The export contains every realm setting and every client setting. An allow-list in the code covers every database column. A test fails when a new column is neither exported nor excluded with a reason, so a new setting cannot be left out by mistake.

| Section | Contents |
|---------|----------|
| `realm` | All realm settings: token lifespans, email (SMTP and provider), password policy, brute force, registration, CAPTCHA, email verification, MFA, WebAuthn, SMS MFA and OTP, magic links, impersonation, events and their retention, rate limits, themes and locales, sessions, adaptive authentication, SCIM, account deletion, mTLS, auth flows. `browserFlow` names the bound flow. |
| `authenticationFlows` | Flows with their steps. |
| `clientScopes` | Scopes with their protocol mappers. |
| `clients` | All client settings: post-logout redirect URIs, step-up (`requiredAcr`), token endpoint authentication, the `tlsClientAuth*` rules and certificate-bound tokens. Also the bound flow (`authFlow`), the default and optional scopes, the service account with its roles and groups (`serviceAccount`) and the registered certificates (`tlsCertificates`). |
| `roles`, `groups` | Realm and client roles, and groups with their parent and role mappings. |
| `identityProviders`, `samlServiceProviders`, `userFederations` | Brokering, SAML service providers, and LDAP federation with its mappers. |
| `tlsTrustAnchors`, `tlsRevokedCertificates` | The realm's certificate authorities and its deny-list. |
| `customAttributes`, `registrationFields`, `organizations`, `consentCategories`, `themes` | Profile attributes, the registration form, organizations with their SSO connections, consent categories with their policies, and theme builder themes. |
| `webhooks`, `auditLogStreams`, `policies`, `continuousRiskPolicies`, `scimAttributeMappings`, `serviceAccounts`, `nhiCredentialPolicies`, `proxyApplications` | The rest of the realm configuration. |
| `users` | Only with `includeUsers=true`. |
| `omitted` | What the export left out, and why. The import ignores it. |

References between objects use names, never database ids:

- a flow by name;
- a client by `clientId`;
- a scope by name;
- a role by name and `clientId`;
- a group by name;
- a user by username.

**Never exported:**

- The realm's signing keys. The imported realm gets a new key pair, so tokens issued by the old realm are not valid there.
- Password hashes and authenticator (TOTP) seeds, except encrypted with a passphrase when you ask for them (see [Credentials](#credentials)).
- Passkeys, recovery codes and enrolled phone numbers.
- Sessions, tokens and one-time codes.
- API keys and SCIM tokens.
- Brute-force and risk counters.
- All event and audit logs.
- NHI identities and their credentials. Their OAuth clients are listed under `omitted`.
- The theme builder's version history. Each theme's current content is exported.

### Secrets

Without `includeSecrets`, the file contains no secrets. With it, the file contains:

- each client's secret **hash**. The secret itself cannot be recovered; the hash keeps the same secret working after import;
- the SMTP password, the CAPTCHA secret keys, and the email and SMS provider credentials, **decrypted**;
- identity provider client secrets, LDAP bind credentials and webhook signing secrets, **decrypted**;
- audit stream HTTP headers and organization SSO connection configuration, with their encrypted values **decrypted**. Without `includeSecrets` these two are left out whole.

Realm signing keys are never exported; the imported realm gets a new key pair. Password hashes and TOTP seeds are not secrets in this sense: they travel only encrypted, see [Credentials](#credentials).

Values encrypted at rest are exported decrypted. The importing server encrypts them again with its own `WEBHOOK_SECRET_KEY`, so the two servers do not need the same key.

:::warning
A file made with `includeSecrets` holds live credentials. Store and transfer it as you would a password vault.
:::

A file without secrets still imports, and the response lists `warnings`. Objects that cannot work without their secret are imported **disabled**:

- identity providers;
- LDAP federations;
- organization SSO connections;
- webhooks, which also get a new random secret.

Confidential clients that authenticate with a secret have none until you regenerate it.

### Response

```json
{
  "version": 2,
  "secretsIncluded": false,
  "usersIncluded": false,
  "realm": { "name": "partner-portal", "displayName": "Partner Portal", "browserFlow": "browser-mfa", "...": "..." },
  "authenticationFlows": [{ "name": "browser-mfa", "steps": ["..."] }],
  "clients": [{ "clientId": "portal", "authFlow": null, "defaultScopes": ["openid"], "serviceAccount": null, "tlsCertificates": [], "...": "..." }],
  "roles": [{ "name": "admin", "description": null, "clientId": null }],
  "groups": [{ "name": "staff", "parentName": null, "roles": [{ "name": "admin", "clientId": null }] }],
  "...": "...",
  "omitted": []
}
```

The full shape is in the OpenAPI document (`/api`).

### Credentials

Without credentials, every user of an imported realm must reset their password and enrol MFA again. To move a realm between environments with its users' sign-ins intact, export it with **encrypted credentials**:

```
POST /admin/realms/:realmName/export
```

```bash
curl -X POST "http://localhost:3000/admin/realms/partner-portal/export" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{"includeSecrets": true, "includeCredentials": true, "passphrase": "<a long passphrase>"}' \
  -o partner-portal.json
```

| Body field | Default | Description |
|---|---|---|
| `includeUsers` | false | As the query parameter of `GET`. |
| `includeSecrets` | false | As the query parameter of `GET`. |
| `includeCredentials` | false | Add the `credentials` section. Users are then always included. |
| `passphrase` | | Required with `includeCredentials`: 12 to 1024 characters. |

The `POST` takes its options in the body so the passphrase never appears in a URL or an access log; without `includeCredentials` it returns the same file as `GET`. It requires the `super-admin` role and is limited to 10 requests a minute.

The `credentials` section holds, per user (by username):

- the **password hash** as stored (Argon2id, or a hash imported from Keycloak, Auth0 or another system), its algorithm and when it was set;
- the verified **authenticator (TOTP)** seed and its parameters.

Passkeys (bound to the host name they were registered on), SMS factors (users verify their number again), recovery codes and password history are not carried.

The section is encrypted: the key is derived from the passphrase with **scrypt** (N=2^17, r=8, p=1, a random 16-byte salt) and the data is encrypted with **AES-256-GCM** (a random 96-bit IV), with every envelope field bound to the ciphertext, so a wrong passphrase and a modified file are both refused:

```json
"credentials": {
  "format": "idenplane-credentials",
  "version": 1,
  "kdf": { "name": "scrypt", "N": 131072, "r": 8, "p": 1, "salt": "…" },
  "cipher": "aes-256-gcm",
  "iv": "…",
  "ciphertext": "…",
  "tag": "…"
}
```

To import such a file, send the passphrase in the `X-Credentials-Passphrase` header (see [Import Realm](#import-realm)). The admin console's **Export Realm** dialog has the option, and **Import Realm** asks for the passphrase when the file has encrypted credentials.

Both the export and the import are recorded in the realm's admin event trail (`REALM`, `CREATE`, `representation.action` `export-credentials` or `import-credentials`, with the number of users), even when admin events are turned off. The passphrase is never stored, logged or recorded.

:::danger Security caveats
- **The file and the passphrase together are your users' credentials.** With both, anyone can run an offline guessing attack on the password hashes and generate every user's one-time codes. The passphrase protects the file only as well as it resists guessing: use a long random one (a password manager's generator, 20 characters or more).
- **Keep them apart.** Send the passphrase through a different channel than the file, and do not store them together.
- **Delete the file** once the import is done. It does not expire, and a later password change does not change the copy in the file.
- **Weak hashes stay weak.** Hashes imported from other systems (PBKDF2 with few iterations, for example) travel as they are until the user's next sign-in upgrades them to Argon2id.
- Only a `super-admin` can make or import such a file; check the admin event trail for `export-credentials` events you did not expect.
:::

## Import Realm

```
POST /admin/realms/import
```

Creates a realm from an export file. Requires the `super-admin` role.

In the admin console, **Import Realm** keeps existing realms by default. To replace one, select **Overwrite existing realm** before choosing the file. Check the realm name and confirm the replacement. This deletes all existing data in that realm, including users, sessions and signing keys. You cannot replace the master realm.

### Query Parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| `overwrite` | false | Replace an existing realm with the same name |

### Headers

| Header | Description |
|--------|-------------|
| `X-Credentials-Passphrase` | The passphrase of a file with an encrypted `credentials` section (see [Credentials](#credentials)). Without it, such a file is refused with `400` and `"code": "credentials_passphrase_required"`; with a wrong one (or a modified file), `400` and `"code": "credentials_passphrase_invalid"`. Nothing is imported in either case. |

### Request Example

```bash
curl -X POST "http://localhost:3000/admin/realms/import?overwrite=true" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d @realm-export.json
```

To import under another name, change `realm.name` in the file.

The request body may be up to **10 MB**, the limit of the import endpoints (every other endpoint keeps 100 KB). A larger file is refused with `413 Payload Too Large`.

### Validation and safety

- **The whole file is checked before anything is written.** The checks cover types, allowed values, unknown fields, references that do not resolve, duplicate names, client authentication rules and certificates. Every authentication flow goes through the same validator as the flow API. Any problem returns `400` with every problem and its path:

  ```json
  {
    "statusCode": 400,
    "message": "Invalid realm import: clients[0].authFlow: no flow named 'browser-mfa' in authenticationFlows",
    "errors": [
      { "path": "clients[0].authFlow", "message": "no flow named 'browser-mfa' in authenticationFlows" }
    ]
  }
  ```

- **One transaction.** If anything fails, nothing is created.
- **`overwrite` is safe.** The old realm is deleted inside the same transaction, so a failed import leaves it exactly as it was. A successful import replaces all of the old realm's data, including users, sessions and signing keys. Tokens the old realm issued stop being valid.
- **Defaults.** A field missing from the file takes the server's default, as for a new realm.
- **Wildcard origins.** The web origin `"*"` is removed from clients, with a warning.
- **Authorization policies** are checked like the policies API checks them: an unknown operator, a value the operator cannot use (an invalid CIDR or regular expression, `in` without an array), or an unknown `effect` or `logic` is a `400` with its path, for example `policies[0].subjectConditions[1]`.

### Response

```json
{
  "realmName": "partner-portal",
  "version": 2,
  "clientsImported": 3,
  "rolesImported": 5,
  "groupsImported": 2,
  "scopesImported": 7,
  "idpsImported": 1,
  "usersImported": 0,
  "flowsImported": 1,
  "credentialsImported": 0,
  "warnings": []
}
```

`credentialsImported` is the number of users whose password hash or authenticator came from the `credentials` section.

Importing a realm whose name already exists returns `409` unless `overwrite=true` is set.

### Version compatibility

| File | Import |
|------|--------|
| `version: 2` | Strict: validated as above. |
| `version: 1` (files from Idenplane before format 2, including `"1.0"`) | Imported with the same field mapping as before, in one transaction. References that do not resolve are skipped, as before. |
| Any other version | `400`. |

Version 1 files never contained the settings that format 2 added, so those settings take their defaults. After importing a version 1 file, check the realm's sign-in protection, rate limits, CAPTCHA, registration, themes and other settings. Export again from the current server to get a complete version 2 file.

### Before you upgrade

- **Scripts that read export files.** The file is now `version: 2`. Scope assignments moved from the top-level `clientScopeAssignments` into each client's `defaultScopes` and `optionalScopes`, and the file has many new sections. Update any script that reads or edits export files.
- **Unknown versions are refused.** An import accepts `version` 1 (`1`, `"1"`, `"1.0"`) or 2 (`2`, `"2"`, `"2.0"`) and answers `400` to anything else. A version 1 section that is not an array of objects is also `400` now.
- **Version 2 imports are strict.** A realm that the server holds today can fail to import again in two cases:
  - **Flows that fail today's flow validator.** Flows created before the stricter validation were not migrated. Run `POST /admin/realms/{realm}/auth-flows/{id}/validate` on each flow and fix it before exporting.
  - **Realm names that are not lowercase slugs**, which a version 1 import could create. Change `realm.name` in the file.
- **Realms already moved with an export file** kept the defaults for every setting version 1 did not carry. Check them, or export and import them again.

## Signing Keys

Each realm signs its access tokens, ID tokens, logout tokens and SAML responses with an RSA key (RS256). A realm can publish more than one key:

- **The current key** is the newest active key. Everything new is signed with it.
- **Previous keys** stay published in the realm's JWKS (`/realms/{realm}/protocol/openid-connect/certs`) and SAML metadata, so what they signed keeps verifying, until an admin or the [rotation schedule](#scheduled-rotation) retires them.
- **The next key** (with scheduled rotation) is published before it signs anything, so relying parties and SAML service providers have it in time. It is listed last in the JWKS.

A token is verified with the published key its `kid` header names. A token whose key was retired, or whose `kid` the realm does not publish, is refused everywhere: userinfo, introspection, revocation, logout and the admin console. The console tab is **Realm settings → Signing keys**.

All four endpoints need an admin. Rotating and retiring need `super-admin`. Both are written to the server log, and recorded as admin events when the realm records them (`adminEventsEnabled`). The schedule's own steps are always recorded, by `system`.

### List Signing Keys

```
GET /admin/realms/:realmName/keys
```

```json
[
  { "kid": "6f1c…", "algorithm": "RS256", "createdAt": "2026-12-01T09:00:00.000Z", "current": true,
    "status": "current", "activatesAt": "2026-12-02T09:00:00.000Z", "retiresAt": null },
  { "kid": "0b9e…", "algorithm": "RS256", "createdAt": "2026-06-01T09:00:00.000Z", "current": false,
    "status": "previous", "activatesAt": null, "retiresAt": "2027-01-02T09:00:00.000Z" },
  { "kid": "d41a…", "algorithm": "RS256", "createdAt": "2027-02-28T09:00:00.000Z", "current": false,
    "status": "next", "activatesAt": "2027-03-02T09:00:00.000Z", "retiresAt": null }
]
```

`status` is `current`, `previous` or `next`. `activatesAt` is when a scheduled key starts (or started) signing; `retiresAt` is when the schedule retires a previous key (`null` with scheduled rotation off). There is no key material in the response. The public keys are in the JWKS.

### Scheduled rotation

```
GET /admin/realms/:realmName/keys/rotation
```

With `signingKeyRotationDays` above `0` the realm rotates its key by itself. The schedule runs on one server of the cluster (the elected leader), every 5 minutes:

1. **Publish.** `signingKeyPrePublishHours` before the current key is `signingKeyRotationDays` old, a new key is added to the JWKS and SAML metadata. It signs nothing yet.
2. **Activate.** At its time it becomes the current key. Every server picks it up with its next request, as after a manual rotation.
3. **Retire.** A replaced key stays published for the retention, then it is deleted. The retention is `signingKeyRetainDays`, but never less than one day more than the longest of `accessTokenLifespan`, `refreshTokenLifespan`, `ssoSessionMaxLifespanRememberMe` and `impersonationMaxDuration` (31 days with the defaults: the 30-day "remember me" session, whose ID token logout takes as `id_token_hint`). `0` means exactly that minimum.

Each step is an admin event of the realm (`adminUserId` `system`, `representation.action` `published`, `activated` or `retired`). A manual rotation still works: it drops a key the schedule had published, and the schedule counts its next period from the new key. With rotation turned off, a key already published still activates at its time, and nothing is retired automatically.

```json
{
  "rotationDays": 90,
  "prePublishHours": 24,
  "retainDays": 0,
  "effectiveRetainDays": 31,
  "nextPublishAt": "2027-02-28T09:00:00.000Z",
  "nextActivationAt": "2027-03-01T09:00:00.000Z",
  "retiresAt": { "0b9e…": "2027-01-02T09:00:00.000Z" }
}
```

New realms rotate every 90 days. Realms created before 0.23.0 keep `0` (rotation by hand only) until you set it. See the [key rotation guide](../guides/key-rotation.mdx).

### Rotate the Signing Key

```
POST /admin/realms/:realmName/keys/rotate
```

| Field | Type | Description |
|---|---|---|
| `retirePrevious` | boolean | Optional, default `false`. Also retire every other key of the same algorithm at once. |
| `algorithm` | string | Optional, default `RS256`. `RS256`, `ES256` (EC P-256) or `EdDSA` (Ed25519). Each algorithm has its own current key; the first call for an algorithm adds its first key. |

A new key is generated and becomes the current key of its algorithm. Every process picks it up with its next request.

```bash
curl -X POST "http://localhost:3000/admin/realms/partner-portal/keys/rotate" \
  -H "x-admin-api-key: your-api-key-here" -H "Content-Type: application/json" -d '{}'
```

```json
{ "current": "6f1c…", "retired": [], "keys": [ … ] }
```

**A planned rotation** (`retirePrevious` false): nothing stops working.

- Relying parties that read the JWKS pick up the new key by its `kid`.
- SAML service providers that refresh the metadata trust both keys.
- Retire the previous key once nothing it signed is still in use. Wait at least the realm's longest token lifetime, and longer if a client verifies against a pinned key or certificate.

**A key that leaked** (`retirePrevious` true): every other key is deleted in the same step.

- Every access token, ID token and logout token signed before stops verifying here.
- Every SAML assertion signed before stops verifying too.
- Users sign in again. Their refresh tokens and SSO sessions are not tokens signed with the key, so they are not ended by the rotation; end them from the sessions API if the incident calls for it.
- Relying parties that cache the JWKS refuse new tokens until they fetch it again.

### Retire a Signing Key

```
DELETE /admin/realms/:realmName/keys/:kid
```

The key is deleted, private half included. It leaves the JWKS and the SAML metadata, and nothing it signed verifies any more. This cannot be undone.

- `200` with `{ "retired": "<kid>", "keys": [ … ] }`.
- `409` for the current key: rotate first.
- `404` for a key the realm does not have.

### Before you rotate

- **Relying parties with a pinned key** must add the new key before the old one is retired. A pinned key is a public key or certificate copied into their configuration, not read from the JWKS or metadata.
- **SAML service providers that do not read the metadata** need the new key too. Its public key is in the metadata as soon as you rotate.
- **Import and export** do not carry keys. An imported realm gets its own new key.

## List Available Themes

```
GET /admin/realms/themes
```

Returns list of themes available for realm customization.

### Request Example

```bash
curl -X GET "http://localhost:3000/admin/realms/themes" \
  -H "x-admin-api-key: your-api-key-here"
```

### Response

```json
[
  {
    "name": "idenplane",
    "displayName": "Idenplane (Default)",
    "description": "...",
    "colors": { "...": "..." },
    "warnings": []
  },
  {
    "name": "midnight",
    "displayName": "Midnight",
    "description": "...",
    "colors": { "...": "..." },
    "warnings": []
  }
]
```

The built-in themes are `idenplane` and `midnight`.

## Send Test Email

```
POST /admin/realms/:realmName/email/test
```

Sends a test email to verify SMTP configuration.

### Request Body

```json
{
  "to": "admin@example.com"
}
```

### Request Example

```bash
curl -X POST "http://localhost:3000/admin/realms/partner-portal/email/test" \
  -H "x-admin-api-key: your-api-key-here" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "admin@example.com"
  }'
```

### Response

```json
{
  "success": true,
  "message": "Test email sent successfully"
}
```

HTTP 200 means the provider accepted the message. When it was not sent the response is an error with the reason in `message`:

| Status | When |
|--------|------|
| `400` | `to` is missing or not an email address, or the realm has no usable email settings |
| `404` | The realm does not exist |
| `502` | The email provider refused the message or could not be reached. The message names the likely cause (credentials, connection, a refused address) without the provider's own error text, which goes to the server log. |

```json
{
  "statusCode": 502,
  "message": "The test email could not be sent: could not connect to the mail server. Check the host, port and TLS setting."
}
```

`POST /admin/realms/:realmName/smtp/test` sends a test message to the realm's own sender address, answers `{"success": true}`, and fails the same way.

## Realm Object Schema

```json
{
  "id": "string (UUID)",
  "name": "string",
  "displayName": "string",
  "enabled": "boolean",
  "registrationAllowed": "boolean",
  "passwordMinLength": "integer",
  "passwordRequireUppercase": "boolean",
  "passwordRequireLowercase": "boolean",
  "passwordRequireDigits": "boolean",
  "passwordRequireSpecialChars": "boolean",
  "passwordHistoryCount": "integer",
  "passwordMaxAgeDays": "integer",
  "passwordBreachCheck": "boolean",
  "passwordBreachMinCount": "integer",
  "accessTokenLifespan": "integer (seconds)",
  "refreshTokenLifespan": "integer (seconds)",
  "offlineTokenLifespan": "integer (seconds)",
  "maxSessionsPerUser": "integer",
  "ssoSessionIdleTimeout": "integer (seconds, 0 = off)",
  "ssoSessionMaxLifespanRememberMe": "integer (seconds, 0 = remember me off)",
  "ssoSessionIdleTimeoutRememberMe": "integer (seconds, 0 = ssoSessionIdleTimeout)",
  "signingKeyRotationDays": "integer (days, 0 = scheduled rotation off)",
  "signingKeyPrePublishHours": "integer (hours)",
  "signingKeyRetainDays": "integer (days, 0 = automatic)",
  "defaultSigningAlg": "RS256 | ES256 | EdDSA (default RS256)",
  "clientRegistrationEnabled": "boolean",
  "clientRegistrationOpen": "boolean",
  "clientRegistrationGrantTypes": "string[]",
  "clientRegistrationRedirectHosts": "string[]",
  "clientRegistrationScopes": "string[]",
  "clientRegistrationAuthMethods": "string[]",
  "bruteForceEnabled": "boolean",
  "maxLoginFailures": "integer",
  "lockoutDuration": "integer (seconds)",
  "failureResetTime": "integer (seconds)",
  "permanentLockoutAfter": "integer",
  "ipLockoutEnabled": "boolean",
  "ipLockoutMaxFailures": "integer",
  "ipLockoutWindow": "integer (seconds)",
  "ipLockoutDuration": "integer (seconds)",
  "orgAdminPortalEnabled": "boolean",
  "smtpHost": "string",
  "smtpPort": "integer",
  "smtpFrom": "string",
  "smtpSecure": "boolean",
  "loginTheme": "string",
  "accountTheme": "string",
  "emailTheme": "string",
  "...": "more settings; see /api",
  "createdAt": "string (ISO 8601)",
  "updatedAt": "string (ISO 8601)"
}
```

## Error Responses

| Status | Error | Description |
|--------|-------|-------------|
| 400 | `ValidationError` | Invalid request body or parameters |
| 401 | `Unauthorized` | Missing or invalid API key |
| 403 | `Forbidden` | Requires super-admin role |
| 404 | `NotFound` | Realm not found |
| 409 | `Conflict` | Realm name already exists |

## Password Policy

The password policy is a set of realm fields, not a policy string:

| Field | Default | Description |
|-------|---------|-------------|
| `passwordMinLength` | `8` | Minimum password length |
| `passwordRequireUppercase` | `false` | At least one uppercase letter |
| `passwordRequireLowercase` | `false` | At least one lowercase letter |
| `passwordRequireDigits` | `false` | At least one digit |
| `passwordRequireSpecialChars` | `false` | At least one special character |
| `passwordHistoryCount` | `0` | Previous passwords that cannot be reused |
| `passwordMaxAgeDays` | `0` | Days until a password expires; `0` never |
| `passwordBreachCheck` | `false` | Refuse passwords found in the Pwned Passwords breach list (fail-open) |
| `passwordBreachMinCount` | `1` | Times a password must appear in the list to be refused |

Passwords are hashed with Argon2id.
