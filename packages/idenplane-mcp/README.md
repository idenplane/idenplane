# idenplane-mcp

First-party MCP (Model Context Protocol) server for [Idenplane](https://idenplane.com) — manage identity in natural language from Claude Desktop, Claude Code, or Cursor.

## Use a scoped admin API key

**Do not give an AI agent the server's `ADMIN_API_KEY`**: it can do everything, in every realm. Since Idenplane 0.24.0 a super-admin creates a [scoped admin API key](https://docs.idenplane.com/security/scoped-admin-api-keys) in the admin console (**Admin API Keys**), limited to some permissions and realms, with an optional expiry and address allow-list:

1. Start from the **Read-only** preset, limited to the realms the agent works on.
2. Add only the write permissions the agent needs (the table below says which tool needs what).
3. Set the key (`iak_…`, shown once) as `IDENPLANE_ADMIN_TOKEN`.

At start-up the server reads the key's own permissions (`GET /admin/auth/permissions`) and **offers only the tools the key allows**: the others are not in `tools/list`. `IDENPLANE_MCP_READ_ONLY=true` keeps to the read tools whatever the key holds. Idenplane still checks every call, by permission and by realm; a call to a realm outside the key's scope fails with `403`.

If the key is refused (`401`/`403`) or the server cannot be reached, the MCP server does not start. Against a server older than 0.24.0 (no `/admin/auth/permissions`), it offers every tool, as before.

## Tools

A write permission includes the read of the same resource.

### Read tools
| Tool | Description | Needs |
|---|---|---|
| `list_realms` | List the realms the key may access | any key |
| `get_realm` | Get realm details | `realms:read` |
| `list_clients` | List OAuth2/OIDC clients in a realm | `clients:read` |
| `list_users` | List users with search and pagination | `users:read` |
| `get_user` | Get a user by ID | `users:read` |
| `list_roles` | List realm roles | `roles:read` |
| `list_groups` | List groups in a realm | `groups:read` |
| `get_group` | Get a group by ID | `groups:read` |
| `list_active_sessions` | List active sessions (realm-wide or per user) | `sessions:read` |
| `query_audit_events` | Query login and admin audit events with filters | `events:read` |

### Write / destructive tools
| Tool | Description | Needs |
|---|---|---|
| `create_realm` | **[WRITE]** Create a new realm | `realms:write` and a key for all realms |
| `create_client` | **[WRITE]** Register a new OAuth2/OIDC client | `clients:write` |
| `create_user` | **[WRITE]** Create a user | `users:write` |
| `set_user_roles` | **[WRITE]** Replace all realm roles for a user | `users:write` |
| `assign_role` | **[WRITE]** Add roles to a user (additive) | `users:write` |
| `create_group` | **[WRITE]** Create a group | `groups:write` |
| `update_group` | **[WRITE]** Update a group | `groups:write` |
| `delete_group` | **[DESTRUCTIVE]** Delete a group | `groups:write` |
| `add_group_member` | **[WRITE]** Add a user to a group | `users:write` |
| `remove_group_member` | **[WRITE]** Remove a user from a group | `users:write` |
| `revoke_session` | **[DESTRUCTIVE]** Terminate an active session | `sessions:write` |

## Configuration

| Variable | Description |
|---|---|
| `IDENPLANE_URL` | Base URL of your Idenplane server (e.g. `http://localhost:3000`) |
| `IDENPLANE_ADMIN_TOKEN` | A scoped admin API key (`iak_…`, see above). `ADMIN_API_KEY` also works, with every tool, but do not hand it to an agent. |
| `IDENPLANE_MCP_READ_ONLY` | `true`: offer only the read tools, whatever the key allows. |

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

The tests create a temporary realm, register a client and user, then verify audit events are recorded — and clean up the test realm afterward.
