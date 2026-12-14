---
id: scoped-admin-api-keys
title: Scoped admin API keys
description: Admin API keys limited to some permissions and realms, with an optional expiry and address allow-list, for automation and AI agents such as the Idenplane MCP server
---

# Scoped admin API keys

Since 0.24.0 a super-admin can create **scoped admin API keys**: named keys for the admin API, each limited to

- a set of **permissions** (`users:read`, `clients:write`, ...),
- **some realms**, or all realms,
- optionally an **expiry**, and
- optionally a list of **client addresses** (IPs or CIDR blocks) it may be used from.

The key is shown once, when it is created; only a hash of it is stored. Each key records when it was last used, and can be revoked at once.

Before 0.24.0 the only key was `ADMIN_API_KEY`, which can do everything on the server. Handing that to a script, a CI job or an AI agent gave it every realm, every admin account and every server-wide operation. A scoped key gives it only what it needs.

## The static `ADMIN_API_KEY` is unchanged

`ADMIN_API_KEY` is not a scoped key and keeps **full access**, as before, so nothing breaks on upgrade: no existing key loses a permission, and the migration only adds a table. Keep it for break-glass and bootstrap, and give everything else a scoped key.

## Permissions

A permission is `<resource>:read` or `<resource>:write`. A write includes the read of the same resource. Every admin route needs exactly one permission: a `GET` (or `HEAD`) needs the read, any other method the write. A `GET` that reveals a secret (a realm export with secrets, for example) needs the write, as it does for the `view-only` role.

| Resource | Covers |
|---|---|
| `realms` | the realm and its settings, signing keys, themes, custom attributes, consent categories, webhooks, TLS trust anchors, registration fields; creating, importing, exporting and deleting realms |
| `users` | users, their credentials, MFA, consents, attributes, groups and role mappings; pending registrations |
| `groups` | groups and their role mappings |
| `roles` | realm and client roles and their composites |
| `clients` | clients, client scopes, SAML service providers, service accounts, non-human identities, proxy applications, SCIM, initial access tokens for dynamic client registration (creating one is a `clients:write`) |
| `sessions` | sessions (realm and per user), session risk, continuous verification |
| `events` | login and admin events, audit streams, risk assessments, statistics |
| `identity-providers` | identity providers, their mappers, user federation |
| `authentication` | authentication flows, risk policies, brute-force protection |
| `authorization` | authorization policies and decisions |
| `organizations` | organizations, members, invitations, SSO connections |
| `impersonation` | signing in as a user (API keys are refused by the handler anyway: impersonation needs an admin user) |
| `system` | server-wide: plugins, upgrades, metrics, usage, version, migrations, setup wizard |
| `admin-accounts` | admin accounts, their realms and MFA, the admin MFA policy, and the keys that encrypt stored secrets (`/admin/secrets/*`: listing them needs `admin-accounts:read`, starting the re-encryption job `admin-accounts:write`, both with a key for all realms). **This amounts to full access**: whoever manages admin accounts can make an admin. |
| `api-keys` | scoped admin API keys themselves (list, create, revoke) |

The mapping from every admin route to its permission is in `src/admin-rbac/admin-permissions.ts`. It is **deny by default**: a route with no mapping is refused to every scoped key, and a test fails when a new admin route has none. The access matrix the RBAC fitness test can write (`ADMIN_RBAC_MATRIX_OUT=matrix.md`) has a column with the permission each route needs.

### Presets

- **Read-only**: every `:read` of realm data (`realms`, `users`, `groups`, `roles`, `clients`, `sessions`, `events`, `identity-providers`, `authentication`, `authorization`, `organizations`). No server-wide resource, no admin accounts, no keys. Since a read that reveals a secret needs the write, a read-only key never sees a secret. This is the preset to give an AI agent first.

## Realms

A key is limited to a list of realms, or covers all realms.

- A key limited to realms reaches only routes of those realms. `GET /admin/realms` lists only them.
- **Server-wide routes** (creating or importing a realm, plugins, upgrades, admin accounts, ...) need a key for all realms, besides the permission. The keys API is the exception: a key limited to realms can create keys for its own realms (see below).
- **The master realm** holds the admin accounts. It can never be in a key's realm list: only a key for all realms reaches it, and changing anything in it also needs `admin-accounts:write`. Otherwise `users:write` there would let a key create itself an admin.

## Keys made by a key

A scoped key with `api-keys:write` can create and revoke keys, but **never one with more power than itself**:

- every permission of the new key must be one the creating key holds (a write covers the read);
- its realms must be among the creating key's realms (a key limited to realms cannot create a key for all realms);
- it cannot outlive the creating key: without an expiry it gets the creating key's, and a later one is refused;
- if the creating key is limited to addresses, the new key is limited to the same ones or fewer (each entry must be one of the creating key's entries); without a list it inherits the creating key's.

A scoped key lists, and revokes, only keys within its own power; others look like they do not exist (`404`). A key without `api-keys:read` / `api-keys:write` cannot manage keys at all. Admin users manage keys as `super-admin`, like every server-wide route; creating one needs a second factor checked in the last 15 minutes, like other sensitive admin actions.

## Using a key

Send it in the `x-admin-api-key` header, like `ADMIN_API_KEY`:

```bash
curl -H "x-admin-api-key: $IDENPLANE_KEY" https://idp.example.com/admin/realms/acme/users
```

Keys look like `iak_<12 hex>_<64 hex>`. The first part (shown in the console and in `GET /admin/api-keys` as `keyPrefix`) identifies the key; the second is the secret.

A refused key gets:

- `401` when the key is unknown, revoked, expired, or used from an address it is not allowed from;
- `403` (`code: admin_api_key_scope`) when the key is valid but does not allow this route, with the reason (`requires users:write`, `realm not in the key scope`, ...).

Scoped keys share the per-address rate limit of `ADMIN_API_KEY` (`ADMIN_API_KEY_RL_PER_MINUTE`, `ADMIN_API_KEY_RL_PER_HOUR`).

### Who am I

`GET /admin/auth/permissions` tells the caller what it may do: for a scoped key, its permissions (with the reads its writes imply), its realms, its name and expiry; for an admin user or `ADMIN_API_KEY`, the permissions its role amounts to. The MCP server reads it to decide which tools to offer.

## API

| Method | Path | Needs |
|---|---|---|
| `GET` | `/admin/api-keys` | `api-keys:read` |
| `POST` | `/admin/api-keys` | `api-keys:write` |
| `PATCH` | `/admin/api-keys/{id}` | `api-keys:write` |
| `POST` | `/admin/api-keys/{id}/rotate` | `api-keys:write` |
| `POST` | `/admin/api-keys/{id}/revoke` | `api-keys:write` |
| `GET` | `/admin/auth/permissions` | any admin credential |

```json
POST /admin/api-keys
{
  "name": "support-agent",
  "permissions": ["users:read", "sessions:read", "events:read"],
  "realms": ["acme"],
  "expiresAt": "2027-06-30T00:00:00.000Z",
  "allowedIps": ["203.0.113.0/24"]
}
```

The response has the key in `key`, once. Give `"allRealms": true` instead of `realms` for all realms. A `description` (up to 500 characters) is optional.

### Editing a key

`PATCH /admin/api-keys/{id}` changes a key's `name`, `description`, `allowedIps` and `expiresAt`, and nothing else: its permissions and realms are fixed when it is made (make a new key for other ones). Editing can only narrow a key:

- `expiresAt` can only move earlier, and must be in the future. A key without expiry can be given one; an expiry cannot be removed or moved later.
- `allowedIps` (`[]` for any address) is changed freely by an admin or the static key. A scoped key limited to addresses can only set a non-empty subset of its own, so it can never open a key to more addresses than it has itself.
- A revoked key cannot be edited (`409`).

```json
PATCH /admin/api-keys/{id}
{
  "description": "Support agent, ticket 1234",
  "allowedIps": ["203.0.113.10"],
  "expiresAt": "2027-03-31T00:00:00.000Z"
}
```

### Rotating a key

`POST /admin/api-keys/{id}/rotate` gives the key a new secret, returned once in `key`; its id, prefix, scope and history stay. `gracePeriodSeconds` (0 to 86400, default 0) keeps the old secret working for that long, so the clients using it can be moved without downtime; with 0 it stops at once. A rotation during a grace period ends the previous one. A revoked or expired key cannot be rotated (`409`).

```json
POST /admin/api-keys/{id}/rotate
{ "gracePeriodSeconds": 3600 }
```

The key's `rotatedAt` and `previousKeyValidUntil` show the last rotation and when the old secret stops working. Editing and rotating need a recent second factor, as creating does.

## Admin console

**Admin API Keys** (super-admins): create a key (name, description, a permission level per resource, the read-only preset, realms or all realms, expiry, addresses), copy it once, see every key with its scope, status and last use, edit its name, description, addresses and expiry, rotate its secret with an optional grace period, and revoke it.

## Audit

Each of these is an admin event of the master realm, recorded even when admin events are off there (resource type `ADMIN_API_KEY`, path `api-keys/{id}`); none carries the key:

- **create** (`CREATE`): who created it, its name, permissions, realms, addresses and expiry;
- **update** (`UPDATE`, `action: update`): who changed it, and the new value of each changed field;
- **rotate** (`UPDATE`, `action: rotate`): who rotated it, and until when the old secret works;
- **revoke** (`DELETE`): who revoked it;
- **use-denied** (`UPDATE`, `action: use-denied`): a request refused by the key's permissions or realms, or because the key is revoked, expired or used from another address, with the reason, method, path and the permission it lacked. The same refusal is recorded once a minute at most, so a looping client cannot flood the trail. An unknown key is not recorded (anyone can send one).

## The MCP server

The [Idenplane MCP server](https://www.npmjs.com/package/idenplane-mcp) (`packages/idenplane-mcp`) gives an AI agent tools over the admin API. Give it a scoped key, not `ADMIN_API_KEY`:

1. Create a key with the **Read-only** preset, limited to the realms the agent works on. Add write permissions only for what the agent must change (`users:write` to create users and assign roles, `groups:write`, `sessions:write` to revoke sessions, ...).
2. Set it as `IDENPLANE_ADMIN_TOKEN`.

At start-up the MCP server reads the key's permissions (`GET /admin/auth/permissions`) and offers only the tools they allow: a tool the key lacks a permission for is not in `tools/list`. `IDENPLANE_MCP_READ_ONLY=true` keeps to the read tools whatever the key holds. The server still checks every call, by permission and by realm: hiding a tool is for the agent's sake, not the enforcement. See the package README for the permission each tool needs.

`idenplane-mcp` 0.2.0 adds user updates, temporary password resets, group and role membership lookups, bulk session revocation and client configuration. Tools supply MCP annotations so clients can identify read-only calls and ask for confirmation on destructive calls. Client secrets stay out of tool results. When the admin API returns `429`, the MCP server uses `Retry-After` to retry up to three times within a 30-second wait budget.
