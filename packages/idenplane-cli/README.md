<p align="center">
  <img src="https://idenplane.com/logo.svg" alt="Idenplane" width="60" />
</p>

<h2 align="center">idenplane-cli</h2>

<p align="center">
  <strong>Official CLI for <a href="https://idenplane.com">Idenplane</a></strong><br />
  <sub>Manage realms, clients, users, roles, and groups on an Idenplane server from the terminal.</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/npm/v/idenplane-cli?label=idenplane-cli" alt="npm idenplane-cli" />
  <img src="https://img.shields.io/badge/node-18%2B-339933" alt="Node 18+" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT" />
</p>

---

## Install

```bash
npm install -g idenplane-cli
```

Requires Node.js 18 or newer. Installs a single `idenplane` binary.

---

## Authenticate

```bash
idenplane login --server https://auth.example.com
```

Prompts for username/password (or pass `--username`/`--password`), or authenticate with a static admin API key instead:

```bash
idenplane login --server https://auth.example.com --api-key <admin-api-key>
```

Credentials are saved to `~/.idenplane/config.json`, encrypted at rest (AES-256-GCM). Inspect or verify the saved config:

```bash
idenplane config show       # server URL and masked credentials
idenplane config validate   # checks the server is reachable and credentials are valid
idenplane whoami            # current authenticated identity
idenplane logout            # clear saved credentials
```

### Environment variables (CI / scripting)

As an alternative to `idenplane login`, set a server URL together with either an API key or a bearer token — no config file is written:

```bash
export IDENPLANE_SERVER_URL=https://auth.example.com
export ADMIN_API_KEY=<admin-api-key>
# — or —
export IDENPLANE_TOKEN=<bearer-token>
```

Commands that offer `--json` write one JSON document to stdout. Keep stderr separate when parsing the result, since it can contain diagnostics, progress and prompts. Check the exit code as well. A failed command can return a report with errors or an `{"error":"..."}` object. An empty response or missing configuration (`config show --json`) prints `null`.

---

## Command reference

### `idenplane realm`

| Command | Description |
|---|---|
| `realm list` | List all realms |
| `realm create <name>` | Create a new realm |
| `realm get <name>` | Get realm details |
| `realm update <name>` | Update a realm |
| `realm delete <name>` | Delete a realm |
| `realm export <name>` | Export a realm to a JSON file |
| `realm import <file>` | Import a realm from a JSON file |

### `idenplane client`

| Command | Description |
|---|---|
| `client list --realm <realm>` | List clients in a realm |
| `client create <clientId>` | Create a client |
| `client get <clientId>` | Get client details |
| `client update <clientId>` | Update a client |
| `client delete <clientId>` | Delete a client |
| `client rotate-secret <clientId>` | Rotate the client secret for a CONFIDENTIAL client |

### `idenplane user`

| Command | Description |
|---|---|
| `user list --realm <realm>` | List users in a realm |
| `user create <username>` | Create a user |
| `user get <id>` | Get a user by ID |
| `user update <id>` | Update a user |
| `user delete <id>` | Delete a user |
| `user set-password <id>` | Set a user's password |
| `user bulk-import` | Import users from a CSV or JSON file |

Page through `user list` with `--first` (zero-based, default `0`) and `--max` (default `50`, up to `1000`).

For `user bulk-import`, CSV columns `enabled`, `emailVerified` and `temporary` accept `true`/`false`, `1`/`0` or `yes`/`no` in any letter case. Leave a cell blank to use the server default. Other values cause a row error. Use booleans in JSON files. Set `temporary` to require a password change at the next password sign-in.

To assign groups during `user bulk-import`, add an optional `groups` field. Use semicolons between group names, IDs, or full paths in CSV. In JSON, use the same string format or an array of strings.

```csv
username,email,groups
alice,alice@example.com,/Engineering/Backend;On-call
bob,bob@example.com,
```

```bash
idenplane user bulk-import --realm acme --file users.csv --dry-run
```

`--dry-run` checks that referenced groups exist in the realm without creating users or changing memberships. A row with an unknown group is reported and skipped. After creating a user, the CLI attempts every group assignment and reports any failures for that row. The user and any successful assignments are kept.

With `--json`, imports return `imported`, `failed` and `errors`. A dry run returns `dryRun`, `valid`, `invalid` and `errors`. Either mode exits with status 1 if any row fails.

### `idenplane role`

| Command | Description |
|---|---|
| `role list --realm <realm>` | List realm roles |
| `role create <name>` | Create a realm role |
| `role get <name>` | Get role details |
| `role update <name>` | Update a realm role |
| `role delete <name>` | Delete a realm role |
| `role assign <userId> <roleName>` | Assign a realm role to a user |
| `role unassign <userId> <roleName>` | Remove a realm role from a user (`role remove` is an alias) |

### `idenplane group`

| Command | Description |
|---|---|
| `group list --realm <realm>` | List groups in a realm |
| `group create <name>` | Create a group |
| `group get <id>` | Get group details |
| `group update <id>` | Update a group |
| `group delete <id>` | Delete a group |
| `group add-member <group> <user> --realm <realm>` | Add a user to a group |
| `group remove-member <group> <user> --realm <realm>` | Remove a user from a group |
| `group members <group> --realm <realm>` | List direct group members (supports `--json`) |

Use a group name, ID, or full path such as `/Engineering/Backend`, and a username or user ID.

### Other commands

| Command | Description |
|---|---|
| `init` | Interactive setup: connect, create a realm, client, and roles |
| `migrate keycloak` | Import from a Keycloak realm export JSON |
| `migrate auth0` | Import from an Auth0 Management API export |
| `migrate zitadel` | Import from a hand-assembled Zitadel Management API export |
| `migrate authentik` | Import from Authentik REST API responses (`--file <path> --realm <name>`; `--add-memberships-to-existing-users` to also update existing users' groups) |
| `upgrade` | Run pre-flight checks then apply database migrations |
| `upgrade:status` | View upgrade audit history |
| `completion <shell>` | Output a shell completion script (bash, zsh, fish) |
| `plugins hash [dir]` | Print or write the plugin integrity manifest (see below) |

Run `idenplane <command> --help` for the full option list of any command.

All `migrate` commands print the server report and exit with status 1 if its `errors` array contains entries, even if the HTTP request succeeded. Warnings alone leave the exit status at 0.

`upgrade --dry-run --json` returns `dryRun` and `pendingMigrations`, which is an empty array when the database is current. A full `upgrade --json` combines preflight checks, applied migrations and health results in a single object. `upgrade:status --json` returns the requested page in `entries` and the overall `total`.

The CLI `upgrade` command applies migrations on the machine where it runs. Take a database backup before running it. Use the [server upgrade workflow](../../docs/docs/deployment/upgrading.mdx) for managed backup and recovery.

### `idenplane plugins hash`

In production (`NODE_ENV=production`) the server loads a plugin only if the SHA-256 of its entry file matches the plugin's entry in an integrity manifest. This command writes that manifest. It works on files and needs no server connection: run it on the machine, or in the image build, that holds the plugins, after the plugin files are final.

```bash
# Plugins in the server's plugins/ directory → plugins/.manifest.json
idenplane plugins hash ./plugins --write

# npm plugins (idenplane-plugin-*) → node_modules/.idenplane-plugin-manifest.json
idenplane plugins hash ./node_modules --npm --write
```

Without `--write` the manifest is printed. It is a JSON object that maps each plugin's directory name (or npm package name) to the lowercase hex SHA-256 of the entry file the server loads: the first of `index.js`, `dist/index.js` and `index.ts` that exists.

```json
{
  "my-plugin": "3f5a…64 hex characters…"
}
```

Only the entry file is hashed. Run the command again whenever a plugin changes; a mismatched plugin is refused in every environment.

---

## Development

```bash
git clone https://github.com/idenplane/idenplane.git
cd idenplane/packages/idenplane-cli
npm install
npm run build
npm run typecheck
npm test
```

### Live integration tests

Use a disposable Idenplane server. The suite runs the built CLI with a temporary home directory, creates unique realms and removes them even after failures. It skips if `/health` is unreachable or unhealthy. The ordinary `npm test` command runs only the unit tests.

To match CI, use Node.js 24 and a test server started with `NODE_ENV=test`, `ADMIN_API_KEY=dev-admin-key`, `ADMIN_API_KEY_RL_PER_MINUTE=300`, the admin user and password from the `sdk-integration` job in `.github/workflows/ci.yml`, and `ADMIN_MFA_REQUIRED=false`. From the repository root, build the local HTTP dependency first and run the suite with the same credentials.

```bash
(cd packages/idenplane-http-internal && npm ci && npm run build)
cd packages/idenplane-cli
npm ci
npm run build
IDENPLANE_URL=http://localhost:3000 \
IDENPLANE_ADMIN_TOKEN=dev-admin-key \
ADMIN_USER="$ADMIN_USER" ADMIN_PASSWORD="$ADMIN_PASSWORD" \
npm run test:integration
```

The suite uses a static admin API key for fixtures and cleanup. If you omit `ADMIN_PASSWORD`, it also uses the key for the saved login. Upgrade coverage stops at `upgrade --dry-run` and `upgrade:status`. The plugin test hashes a local fixture.

---

## License

MIT. See [LICENSE](./LICENSE).
