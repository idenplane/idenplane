# idenplane-mcp

First-party MCP (Model Context Protocol) server for [Idenplane](https://idenplane.com) — manage identity in natural language from Claude Desktop, Claude Code, or Cursor.

`idenplane-mcp` 0.3.0 runs over stdio against Idenplane 1.2.0 or later. Remote HTTP mode (OAuth connectors for claude.ai, ChatGPT and Codex CLI) needs Idenplane 1.3.0 or later with `MCP_REMOTE_ENABLED=true`. On 1.1.0, `set_user_password` with `temporary` sets a permanent password, because the server ignores the flag, and `list_role_members` returns 404.

## Use a scoped admin API key with local stdio

**Do not give an AI agent the server's `ADMIN_API_KEY`**: it can do everything, in every realm. Since Idenplane 0.24.0 a super-admin creates a [scoped admin API key](https://docs.idenplane.com/security/scoped-admin-api-keys) in the admin console (**Admin API Keys**), limited to some permissions and realms, with an optional expiry and address allow-list:

1. Start from the **Read-only** preset, limited to the realms the agent works on.
2. Add only the write permissions the agent needs (the table below says which tool needs what).
3. Set the key (`iak_…`, shown once) as `IDENPLANE_ADMIN_TOKEN`.

At start-up the server reads the key's own permissions (`GET /admin/auth/permissions`) and **offers only the tools the key allows**: the others are not in `tools/list`. `IDENPLANE_MCP_READ_ONLY=true` keeps to the read tools whatever the key holds. Idenplane still checks every call, by permission and by realm; a call to a realm outside the key's scope fails with `403`.

If the key is refused (`401`/`403`) or the server cannot be reached, the MCP server does not start. Against a server older than 0.24.0 (no `/admin/auth/permissions`), it assumes a full-access key and still applies `IDENPLANE_MCP_READ_ONLY`.

## Tools

A write permission includes the read of the same resource. All tools declare a title and MCP hints for read-only, destructive, idempotent, and open-world behavior. Clients can use the destructive hint to ask for confirmation before a call.

### Read tools
| Tool | Description | Needs |
|---|---|---|
| `list_realms` | List `id`, `name`, `displayName` and `enabled` for realms the key may access | any key |
| `get_realm` | Get the full realm configuration | `realms:read` |
| `list_clients` | List OAuth2/OIDC clients in a realm | `clients:read` |
| `get_client` | Get client configuration by client identifier or UUID | `clients:read` |
| `list_users` | List users with search and pagination | `users:read` |
| `get_user` | Get a user by ID, including whether a password change is required | `users:read` |
| `get_user_roles` | Get directly assigned realm roles and effective realm and client roles | `users:read` |
| `list_user_groups` | List a user's direct group memberships | `users:read` |
| `list_roles` | List realm roles | `roles:read` |
| `list_role_members` | List direct holders of a realm role with `first` and `max` | `roles:read` |
| `list_groups` | List groups in a realm | `groups:read` |
| `get_group` | Get a group by ID | `groups:read` |
| `list_group_members` | List direct group members with `first` and `max` | `groups:read` |
| `list_active_sessions` | List active sessions (realm-wide or per user) | `sessions:read` |
| `query_audit_events` | Query login and admin audit events with filters, including `actorName` on admin events when available | `events:read` |

### Write / destructive tools
| Tool | Description | Needs |
|---|---|---|
| `create_realm` | **[WRITE]** Create a new realm | `realms:write` and a key for all realms |
| `create_client` | **[WRITE]** Register a client with redirect URIs, web origins and post-logout redirect URIs | `clients:write` |
| `update_client` | **[WRITE]** Update only the supplied client settings | `clients:write` |
| `delete_client` | **[DESTRUCTIVE]** Delete a client | `clients:write` |
| `create_user` | **[WRITE]** Create a user, optionally with a temporary password | `users:write` |
| `update_user` | **[DESTRUCTIVE]** Update only the supplied user fields. Disabling an account revokes its sessions. | `users:write` |
| `delete_user` | **[DESTRUCTIVE]** Delete a user | `users:write` |
| `set_user_password` | **[DESTRUCTIVE]** Reset a user's password and revoke their sessions | `users:write` |
| `set_user_roles` | **[DESTRUCTIVE]** Replace all realm roles for a user | `users:write` |
| `assign_role` | **[WRITE]** Add roles to a user (additive) | `users:write` |
| `remove_user_roles` | **[DESTRUCTIVE]** Remove selected directly assigned realm roles from a user | `users:write` |
| `create_group` | **[WRITE]** Create a group | `groups:write` |
| `update_group` | **[WRITE]** Update a group | `groups:write` |
| `delete_group` | **[DESTRUCTIVE]** Delete a group | `groups:write` |
| `add_group_member` | **[WRITE]** Add a user to a group | `users:write` |
| `remove_group_member` | **[DESTRUCTIVE]** Remove a user from a group | `users:write` |
| `revoke_session` | **[DESTRUCTIVE]** Terminate an active session | `sessions:write` |
| `revoke_user_sessions` | **[DESTRUCTIVE]** Revoke all sessions for a user in one request. The API confirms success without a session count. | `sessions:write` |

### Passwords and client secrets

`set_user_password` defaults to `temporary: true`. `create_user` uses the same default when it receives a password. Prefer temporary passwords so users have to change them at their next sign-in. Share a temporary password only as needed through a secure channel, and keep it out of chat replies and logs.

Client secrets must stay out of the model's context. MCP offers no tool to retrieve or regenerate them, and `create_client` strips the one-time secret from its response. Use the admin console to manage confidential client credentials.

### Rate limit

The admin API key limit is 60 requests per minute. On HTTP `429`, the MCP server retries up to three times, waiting `Retry-After` seconds between attempts (two seconds if the header is missing or invalid). If the next wait would bring the total wait over 30 seconds, or the retries run out, the tool asks the caller to slow down. Other HTTP errors are returned immediately.

## Local configuration

| Variable | Description |
|---|---|
| `IDENPLANE_URL` | Base URL of your Idenplane server (e.g. `http://localhost:3000`) |
| `IDENPLANE_ADMIN_TOKEN` | A scoped admin API key (`iak_…`, see above). `ADMIN_API_KEY` also works, with every tool, but do not hand it to an agent. |
| `IDENPLANE_MCP_READ_ONLY` | `true`: offer only the read tools, whatever the key allows. |

## Remote (HTTP) mode

Run `idenplane-mcp` as a stateless Streamable HTTP server for remote connectors. Each admin signs in through the master realm and approves read or write access. The connector exchanges the admin's MCP token for a separate admin API token and offers tools based on `GET /admin/auth/permissions`.

On the Idenplane server, enable `MCP_REMOTE_ENABLED=true` and configure the matching values below. On the MCP process, **unset `IDENPLANE_ADMIN_TOKEN`** or startup will fail. Both public URLs require HTTPS except on `localhost` or `127.0.0.1`.

| MCP process variable | Value |
|---|---|
| `IDENPLANE_MCP_TRANSPORT` | Set to `http`. Defaults to `stdio`. |
| `IDENPLANE_URL` | Required Idenplane base URL reachable from this process. May be internal. |
| `IDENPLANE_PUBLIC_URL` | Idenplane's public `BASE_URL`. Defaults to `IDENPLANE_URL`. The issuer appends `/realms/master`. |
| `IDENPLANE_MCP_PUBLIC_URL` | Required. Must exactly match `MCP_PUBLIC_URL`, e.g. `https://auth.example.com/mcp`. |
| `IDENPLANE_MCP_CLIENT_ID` | Match `MCP_SERVER_CLIENT_ID`. Defaults to `idenplane-mcp-server`. |
| `IDENPLANE_MCP_CLIENT_SECRET` | Required secret matching `MCP_SERVER_CLIENT_SECRET`. Keep it on the servers. |
| `IDENPLANE_MCP_ADMIN_AUDIENCE` | Match `MCP_ADMIN_API_AUDIENCE`. Defaults to `idenplane-admin-api`. |
| `HOST` / `PORT` | Listen address and port. Defaults to `0.0.0.0` and `8080`. |
| `IDENPLANE_MCP_ALLOWED_ORIGINS` | Comma-separated origins. Empty by default. Requests without an `Origin` header are allowed. |
| `IDENPLANE_MCP_READ_ONLY` | Set to `true` to hide write tools even with write consent. Defaults to off. |

For the example URL, send MCP requests to `POST /mcp` with a bearer token in the Authorization header. The public metadata endpoints are `GET /.well-known/oauth-protected-resource` and `GET /.well-known/oauth-protected-resource/mcp`. The MCP path and metadata suffix follow the configured URL. `GET /healthz` returns `ok`.

The MCP process caches exchanged credentials and permissions until 30 seconds before either token expires, whichever comes first. Revoking consent takes effect within the token lifetime. The admin API still checks each call against the admin's current role and realms.

In **claude.ai → Settings → Connectors → Add custom connector**, enter the full MCP public URL. Connect, sign in and review the requested access. For Docker, Helm and reverse proxy setup, see the [Remote MCP guide](https://docs.idenplane.com/guides/remote-mcp).

## Claude Desktop

Add this to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "idenplane": {
      "command": "npx",
      "args": ["-y", "idenplane-mcp"],
      "env": {
        "IDENPLANE_URL": "http://localhost:3000",
        "IDENPLANE_ADMIN_TOKEN": "iak_your-scoped-key"
      }
    }
  }
}
```

## Claude Code

Run once to register the server for this project:

```bash
claude mcp add idenplane \
  -e IDENPLANE_URL=http://localhost:3000 \
  -e IDENPLANE_ADMIN_TOKEN=iak_your-scoped-key \
  -- npx -y idenplane-mcp
```

Or add it globally (available in all projects):

```bash
claude mcp add --scope user idenplane \
  -e IDENPLANE_URL=http://localhost:3000 \
  -e IDENPLANE_ADMIN_TOKEN=iak_your-scoped-key \
  -- npx -y idenplane-mcp
```

## Cursor

Add to `.cursor/mcp.json` in your project root:

```json
{
  "mcpServers": {
    "idenplane": {
      "command": "npx",
      "args": ["-y", "idenplane-mcp"],
      "env": {
        "IDENPLANE_URL": "http://localhost:3000",
        "IDENPLANE_ADMIN_TOKEN": "iak_your-scoped-key"
      }
    }
  }
}
```

## Local development

```bash
cd packages/idenplane-mcp
npm install
npm run build

# Run against a local Idenplane instance
IDENPLANE_URL=http://localhost:3000 \
IDENPLANE_ADMIN_TOKEN=dev-admin-key \
node dist/index.js
```

## Integration tests

Start Idenplane locally first (`docker compose up db -d && npm run start:dev` from the repo root), then:

```bash
cd packages/idenplane-mcp
npm install && npm run build

IDENPLANE_URL=http://localhost:3000 \
IDENPLANE_ADMIN_TOKEN=dev-admin-key \
npm test
```

The tests create a temporary realm to exercise client settings, user lifecycle, group and role membership, session revocation and audit events. They remove the test realm afterward.
