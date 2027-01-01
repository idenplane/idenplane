---
id: environment-variables
title: Environment Variables
sidebar_position: 1
description: Reference for the Idenplane environment variables and configuration options.
---

# Environment Variables

Idenplane's server settings come from environment variables; realm settings are made in the admin console or the admin API. This reference documents the variables with their defaults, requirements, and examples. A few specialised ones are documented with their feature: `WEBHOOK_ALLOW_PRIVATE_TARGETS` and `WEBHOOK_RETRY_DELAYS_MS` in [Webhooks](../guides/webhooks.mdx), `BACKUP_DIR`, `PG_BIN_DIR` and `UPGRADE_*` in [Upgrading](../deployment/upgrading.mdx), and `SMS_REALM_HOURLY_LIMIT` in [MFA](../guides/mfa.mdx).

---

## Quick Reference

| Variable                  | Default                                                  | Required          | Description                                                                                                                                                                                                                                                                                                                                                |
| ------------------------- | -------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`            | —                                                        | Yes               | PostgreSQL connection string                                                                                                                                                                                                                                                                                                                               |
| `DATABASE_MIGRATION_URL`  | —                                                        | No                | URL the Docker image uses for `prisma migrate deploy` only. Defaults to `DATABASE_URL`, with `sslmode=verify-full`/`verify-ca` and `sslrootcert` translated to Prisma's `sslmode=require&sslcert=…&sslaccept=strict` so migrations verify the database certificate too                                                                                     |
| `PORT`                    | `3000`                                                   | No                | Server port                                                                                                                                                                                                                                                                                                                                                |
| `NODE_ENV`                | unset (non-production); `production` in the Docker image | No                | Environment: `development`, `production`                                                                                                                                                                                                                                                                                                                   |
| `BASE_URL`                | `http://localhost:3000`                                  | No                | Public URL for redirects and emails                                                                                                                                                                                                                                                                                                                        |
| `ROOT_REDIRECT_ENABLED` | `true` | No | Redirect a browser that opens the server root to `/console/` with HTTP 302. Scripts, health checks and API clients still get 404 there. Set `false` to return 404 at the root for browsers too and omit the console link on the 404 page. |
| `REFRESH_TOKEN_REUSE_GRACE_SECONDS` | `10` | No | Seconds after rotation that the same client and key can retry a refresh token. Set an integer from 0 to 60. Zero disables the grace period. |
| `ADMIN_API_KEY`           | —                                                        | Yes (prod)        | API key for admin endpoints; see [API Authentication](#api-authentication)                                                                                                                                                                                                                                                                                 |
| `WEBHOOK_SECRET_KEY`      | —                                                        | Yes (prod)        | AES-256-GCM key for every secret stored encrypted (not only webhooks)                                                                                                                                                                                                                                                                                      |
| `WEBHOOK_ENCRYPTION_SALT` | —                                                        | Yes (prod)        | Salt for webhook key derivation                                                                                                                                                                                                                                                                                                                            |
| `REDIS_URL`               | —                                                        | No                | Redis connection string                                                                                                                                                                                                                                                                                                                                    |
| `THROTTLE_TTL`            | `60000`                                                  | No                | Rate limit window (ms)                                                                                                                                                                                                                                                                                                                                     |
| `THROTTLE_LIMIT`          | `100`                                                    | No                | Max requests per window                                                                                                                                                                                                                                                                                                                                    |
| `TRUSTED_PROXIES`         | —                                                        | No                | Trusted proxy IPs or CIDR blocks                                                                                                                                                                                                                                                                                                                           |
| `GEOIP_PROVIDER`          | `none`                                                   | No                | Where geo-IP lookups (impossible travel, network context, sign-in locations) send the user's IP: `none` (no lookups), `maxmind` (local MaxMind databases: the address never leaves the server), `ip-api-pro` (`https://pro.ip-api.com`, needs `GEOIP_API_KEY`), or `ip-api` (the free endpoint, **plain HTTP**: the address and answer travel unencrypted) |
| `GEOIP_MAXMIND_CITY_DB`   | —                                                        | With `maxmind`    | Path to a MaxMind City database (`GeoLite2-City.mmdb` or `GeoIP2-City.mmdb`): country, city and coordinates. GeoLite2 is free with a MaxMind account and licence key; run `geoipupdate` to keep it current, and a replaced file is picked up without a restart                                                                                             |
| `GEOIP_MAXMIND_ASN_DB`    | —                                                        | No                | Path to a MaxMind ASN database (`GeoLite2-ASN.mmdb`). It supplies the network number and organisation. The City and ASN databases do not report VPNs, proxies, Tor or hosting. |
| `GEOIP_API_KEY`           | —                                                        | With `ip-api-pro` | ip-api Pro key. Without it, `ip-api-pro` makes no lookups                                                                                                                                                                                                                                                                                                  |
| `TOR_EXIT_LIST`           | `none`                                                   | No                | Local Tor exit detection. Set `tor-project` for Onionoo, an HTTP or HTTPS URL for a mirror, or an absolute path for a local file |
| `TOR_EXIT_LIST_MAX_AGE_HOURS` | `24`                                                 | No                | Maximum age of the list in hours. Use an integer from 2 to 168. Invalid values fall back to 24 |
| `SWAGGER_ENABLED`         | on outside production, off in production                 | No                | `true` publishes Swagger UI (`/api`) and the OpenAPI document (`/api-json`) in production too; `false` turns them off everywhere                                                                                                                                                                                                                           |
| `MTLS_ENABLED`            | `false`                                                  | No                | Client certificates (RFC 8705); see [Client Certificates](#client-certificates-mtls)                                                                                                                                                                                                                                                                       |
| `DPOP_PROOF_MAX_AGE_SECONDS`| `60`                                                     | No                | Accepted clock difference of a DPoP proof (RFC 9449), 5 to 600; see [DPoP](#dpop)                                                                                                                                                                                                                                                                          |
| `BOOTSTRAP_FILE`          | —                                                        | No                | Path of a bootstrap document: at the first start of a fresh instance, its realms are created and the setup wizard is closed; see [Unattended Bootstrap](../deployment/unattended-bootstrap.md)                                                                                                                                                             |
| `BOOTSTRAP_JSON`          | —                                                        | No                | The bootstrap document itself, instead of `BOOTSTRAP_FILE` (not both). Treat it as a secret if it holds any                                                                                                                                                                                                                                                |

Both `ip-api` and `ip-api-pro` use one `proxy` flag for VPNs, proxies and Tor exits. The `hosting` flag covers hosting, colocation and data centers. Applications can report VPNs and Tor exits separately.

Tor detection works with any `GEOIP_PROVIDER`, including `none`. With `TOR_EXIT_LIST=tor-project`, one server (the cluster leader) downloads the public list hourly over HTTPS from `onionoo.torproject.org`. For a URL, the leader contacts that mirror instead. It retries failed downloads after 15 minutes. Each server checks PostgreSQL for changes every minute and matches addresses in memory. No user IP leaves the server for this check. A match adds 15 points to the continuous verification network signal and does not block access by itself. The list does not detect VPNs. If the Helm chart's `networkPolicy` is on, allow this outgoing connection in `networkPolicy.egress.extraRules`.

Mirrors and files accept Onionoo JSON, one IP per line (blank lines and `#` comments are ignored), or TorDNSEL `ExitAddress` lines. The limits are 8 MB and 200,000 public addresses. Onionoo measures only IPv4 exits. Idenplane includes the relay's own IPv4 addresses and uses its IPv6 addresses only when it publishes an IPv6 exit policy.

Each server reads a local file independently and checks its modification time every minute. Age starts at Onionoo's UTC `relays_published` time, or for text lists at download time or file modification time. A failed refresh keeps the last list until it expires. After that the answer is unknown. Check `tor_exit_list` in `GET /admin/upgrade/health` for the address count, age or a warning.

---

## Database

Idenplane runs on **PostgreSQL 16 or later**, and only on PostgreSQL. A managed service works well: Amazon RDS or Aurora PostgreSQL, Google Cloud SQL, Azure Database for PostgreSQL, Supabase or Neon.

```bash
DATABASE_URL=postgresql://idenplane:idenplane@localhost:5432/idenplane
```

In production, connect over TLS and verify the server certificate (`sslmode=verify-full`); see the [Production Checklist](../deployment/production.md).

---

## Server

Control the server's network and runtime settings.

| Variable     | Default                                 | Required | Description                                                                                                                                                            |
| ------------ | --------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`       | `3000`                                  | No       | Port the server listens on                                                                                                                                             |
| `NODE_ENV`   | unset                                   | No       | Environment: `development`, `production`, `test`. Unset counts as non-production; the Docker image sets `production`                                                   |
| `BASE_URL`   | `http://localhost:3000`                 | No       | Public URL used for redirects, emails, and OAuth callbacks. Startup removes trailing slashes and warns when the value is absent in production.                                                                                                             |
| `ROOT_REDIRECT_ENABLED` | `true` | No | Redirect a browser that opens the server root to `/console/` with HTTP 302. Scripts, health checks and API clients still get 404 there. Set `false` to return 404 at the root for browsers too and omit the console link on the 404 page. |
| `LOG_LEVEL`  | `info` in production, `debug` otherwise | No       | Lowest level written to the log: `fatal`, `error`, `warn`, `info`, `debug`, `trace`                                                                                    |
| `LOG_ACCESS` | `errors`                                | No       | Which HTTP requests get an access-log line: `errors` (failed requests only: 4xx as `warn`, 5xx as `error`), `all` (every request, successful ones at `info`), or `off` |

### Examples

```bash
# Default development settings
PORT=3000
NODE_ENV=development
BASE_URL=http://localhost:3000
ROOT_REDIRECT_ENABLED=true

# Production settings
PORT=3000
NODE_ENV=production
BASE_URL=https://auth.example.com
ROOT_REDIRECT_ENABLED=true
```

The console stays at `/console/` with either setting. To restrict access, apply access controls at the proxy. Use `/health/live` for liveness and `/health/ready` for readiness.

On an unknown path, a `GET` or `HEAD` that prefers `text/html` gets an HTML 404 in English or Arabic according to `Accept-Language`. Other requests, including those with only `Accept: */*`, get the JSON 404 with `message` set to `Not Found`. A `HEAD` response carries only the headers.

Startup warns when `BASE_URL` uses plain HTTP except on `localhost`, hostnames ending in `.localhost` (such as `idp.localhost`), `127.0.0.1` and `[::1]`. Use HTTPS in production.

An access-log line for every request costs throughput on the busiest endpoints (token, introspection, discovery), so by default only failed requests are logged. Set `LOG_ACCESS=all` to log every request, for example while investigating traffic. Application logs (sign-in failures, admin changes, errors) are written whatever `LOG_ACCESS` says.

---

## Security

:::warning
The following variables are **required in production**. Idenplane will refuse to start if you use placeholder values in a production environment.
:::

### API Authentication

See [Remote MCP](../guides/remote-mcp.mdx) for the matching MCP process settings, proxy routes and connector setup.

| Variable                        | Default                                                    | Required                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | ---------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_API_KEY`                 | —                                                          | Yes (prod)              | Secret API key for admin endpoints. In production it must be at least 32 characters and not a placeholder, or the server exits at startup. The Docker image refuses to start in production without it; run from source, an unset key only disables API-key authentication                                                                                                                                                                                         |
| `ADMIN_USER`                    | `admin`                                                    | No                      | Initial admin username (only used on first run)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ADMIN_PASSWORD`                | None: generated outside production                         | Production, first start | Initial admin password (only used on first run). There is no default password. Outside production, an unset value gets a random password that is printed once in the log of the first start. `admin` and the documented placeholders are refused (outside production, `ALLOW_INSECURE_ADMIN_PASSWORD=true` accepts them for a throwaway local instance). With `NODE_ENV=production` the first start refuses a missing, default or shorter-than-12-character value |
| `ALLOW_INSECURE_ADMIN_PASSWORD` | `false`                                                    | No                      | Outside production only: accept `admin` or a documented placeholder as `ADMIN_PASSWORD`. Never set it on an instance anyone else can reach                                                                                                                                                                                                                                                                                                                        |
| `MCP_REMOTE_ENABLED`            | `false`                                                    | No                      | Set to `true` for master-realm connector registration, sign-in and delegated admin API access. Turning it off leaves the database rows in place and stops connector sign-in, refresh, exchange and delegated access.                                                                                                                                                                                                                                              |
| `MCP_ADMIN_API_AUDIENCE`        | `idenplane-admin-api`                                      | No                      | The audience a delegated MCP token must include to reach the admin API.                                                                                                                                                                                                                                                                                                                                                                                           |
| `MCP_SERVER_CLIENT_ID`          | `idenplane-mcp-server`                                     | No                      | The admin API accepts delegated tokens only for this MCP server client ID.                                                                                                                                                                                                                                                                                                                                                                                        |
| `MCP_PUBLIC_URL`                | —                                                          | When enabled            | Public MCP endpoint and access token audience, e.g. `https://auth.example.com/mcp`. HTTPS is required except in development.                                                                                                                                                                                                                                                                                                                                      |
| `MCP_SERVER_CLIENT_SECRET`      | —                                                          | When enabled            | Random secret shared with the confidential MCP server client. At least 32 characters, no placeholders. The server stores its hash at startup.                                                                                                                                                                                                                                                                                                                     |
| `MCP_REDIRECT_HOSTS`            | `claude.ai,claude.com,chatgpt.com`                                     | No                      | Comma-separated HTTPS redirect hosts for new registrations. Names match exactly unless prefixed with `*.` for subdomains. Loopback (`localhost`, `127.0.0.1`, `[::1]`) always allows HTTP or HTTPS on any port.                                                                                                                                                                                                                                                   |
| `MCP_ACCESS_TOKEN_TTL`          | `600`                                                      | No                      | Lifetime in seconds for connector access tokens. Exchanged admin tokens also expire no later than the original token.                                                                                                                                                                                                                                                                                                                                             |
| `ADMIN_MFA_REQUIRED`            | unset                                                      | No                      | `true` requires a second factor (authenticator app or passkey) for every admin, and the console cannot turn it off. `false` turns the requirement off whatever is stored; use it only to recover. Unset: the **Require a second factor for every admin** setting decides, which is on for installs created with 0.11.0 or later and off after an upgrade. See [Admin console MFA](/security/admin-mfa)                                                            |
| `ADMIN_WEBAUTHN_RP_ID`          | master realm's WebAuthn RP ID, else the host of `BASE_URL` | No                      | Relying-party ID of the admin console's passkeys                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ADMIN_WEBAUTHN_ORIGINS`        | origin of `BASE_URL`                                       | No                      | Comma-separated origins the console is served from, for its passkeys. Set it when the console is reached on another host name                                                                                                                                                                                                                                                                                                                                     |

Generate a secure key:

```bash
# Generate a 32-byte random key
openssl rand -hex 32
```

```bash
# Production example
ADMIN_API_KEY=REPLACE_ME_WITH_A_STRONG_RANDOM_SECRET
ADMIN_USER=admin
ADMIN_PASSWORD=REPLACE_WITH_OUTPUT_OF_openssl_rand_hex_24
```

#### How the first admin password is chosen

The first start creates the `master` realm and its admin (`ADMIN_USER`, default `admin`). Its password is:

- `ADMIN_PASSWORD`, when it is set to a unique value. It is never written to the log.
- Outside production, when `ADMIN_PASSWORD` is unset: a random password. The first start prints it **once** in a warning. Sign in with it and change it in the console. It is never printed again, so if you miss it, set `ADMIN_PASSWORD` on a fresh database or sign in with `ADMIN_API_KEY` and reset the password.
- `admin` and the documented placeholders (`password`, `changeme`, `change_this_password`, `REPLACE_ME_WITH_A_STRONG_PASSWORD`) are refused, and the start fails. Outside production only, `ALLOW_INSECURE_ADMIN_PASSWORD=true` accepts them.
- With `NODE_ENV=production`, a missing or shorter-than-12-character value is refused as well.

`npm run start:prod` does not set `NODE_ENV`, so an instance run from source follows the non-production rules: it still never gets a known password. `node scripts/setup-env.cjs` and the Helm chart generate a random `ADMIN_PASSWORD` for you; the Docker Compose files refuse to start without one.

### Webhook Encryption

| Variable                           | Default                   | Required   | Description                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBHOOK_SECRET_KEY`               | —                         | Yes (prod) | 32-byte (or longer) key from which the AES-256-GCM key for every secret stored encrypted is derived: webhook, identity provider, LDAP, SMTP and provider secrets, audit stream headers, SSO connection secrets, signing keys and TOTP seeds. See [Production → Encryption at rest](../deployment/production.md#encryption-at-rest)                        |
| `WEBHOOK_ENCRYPTION_SALT`          | —                         | Yes (prod) | 16-byte salt used when deriving the AES key via scrypt                                                                                                                                                                                                                                                                                                    |
| `WEBHOOK_SECRET_KEY_PREVIOUS`      | —                         | No         | Only while [rotating the encryption key](../deployment/production.md#rotating-the-encryption-key): the old `WEBHOOK_SECRET_KEY`. Decrypts only; on start, every value under it is re-encrypted with the current key. Defaults to `WEBHOOK_SECRET_KEY` when only the salt changes. Remove it once the log reports `Key rotation complete`. Never generated |
| `WEBHOOK_ENCRYPTION_SALT_PREVIOUS` | —                         | No         | Only while rotating: the old `WEBHOOK_ENCRYPTION_SALT`. Defaults to `WEBHOOK_ENCRYPTION_SALT` when only the key changes                                                                                                                                                                                                                                   |
| `STORED_SECRETS_ACCEPT_KEY`        | —                         | No         | `true` for one start only: accept the configured key when the first start of encryption at rest finds stored values that look encrypted but do not decrypt (plaintext that merely looks like ciphertext). Never set it to get past a wrong key                                                                                                            |
| `STORED_SECRETS_ACCEPT_UNREADABLE` | —                         | No         | `true` for one start only: start although some stored secrets decrypt with no configured key (with neither key during a rotation). They are left as they are and logged; set each again. Without it, such a value stops the start and nothing is rewritten                                                                                                |
| `SECRETS_DECRYPT_KEY_<n>`          | —                         | No         | A decrypt-only key (n = 1, 2, …): a former, or the next, `WEBHOOK_SECRET_KEY`. Values under it stay readable; the start does not move them, the [re-encryption job](../deployment/secrets-encryption-keys.md#the-re-encryption-job) does. Remove it once the job reports nothing left under it. Never generated                                           |
| `SECRETS_DECRYPT_SALT_<n>`         | `WEBHOOK_ENCRYPTION_SALT` | No         | The salt of `SECRETS_DECRYPT_KEY_<n>`, when it differs                                                                                                                                                                                                                                                                                                    |
| `SECRETS_KMS_PROVIDER`             | —                         | No         | `aws-kms` or `vault-transit`: encrypt stored secrets with a data key wrapped by that KMS (envelope encryption). The other `SECRETS_KMS_*` variables are listed in [Secrets Encryption Keys](../deployment/secrets-encryption-keys.md#envelope-encryption-with-a-kms); each is checked at start                                                            |
| `SECRETS_KMS_KEY_ID`               | —                         | With a KMS | AWS: key id, ARN or `alias/<name>`. Vault: the transit key name                                                                                                                                                                                                                                                                                           |
| `SECRETS_KMS_ACTIVE`               | `true`                    | No         | `false`: the KMS data key decrypts but does not encrypt (staged rollout, or moving off the KMS)                                                                                                                                                                                                                                                           |
| `SECRETS_KMS_CACHE_TTL_SECONDS`    | `3600`                    | No         | How long an unwrapped data key may be used (60 to 604800); unwrapped again every half of it                                                                                                                                                                                                                                                               |

```bash
# Generate webhook encryption key
openssl rand -hex 32

# Generate encryption salt
openssl rand -hex 16
```

```bash
# Production example
WEBHOOK_SECRET_KEY=REPLACE_ME_WITH_A_STRONG_RANDOM_SECRET
WEBHOOK_ENCRYPTION_SALT=REPLACE_ME_WITH_A_UNIQUE_RANDOM_SALT
```

:::warning
`WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT` cannot simply be replaced: every stored encrypted secret (signing keys and TOTP seeds included) would become unreadable, so Idenplane refuses to start with a different key. To change them, rotate the key: [without downtime](../deployment/secrets-encryption-keys.md#rotating-the-key-without-downtime) with `SECRETS_DECRYPT_KEY_1` and the re-encryption job, or [with a restart](../deployment/production.md#rotating-the-encryption-key) with `WEBHOOK_SECRET_KEY_PREVIOUS` / `WEBHOOK_ENCRYPTION_SALT_PREVIOUS`. Back both values up separately from the database.
:::

---

### Sign-in

| Variable                     | Default | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_FLOW_RUNTIME_ENABLED`  | off     | No       | `true` lets realms run bound custom auth flows at login (see [Custom Auth Flows](/guides/auth-flows)). Off: every realm uses the built-in login.                                                                                                                                                                                                                                                                                                                                   |
| `RECAPTCHA_SECRET_KEY`       | —       | No       | reCAPTCHA v3 secret used for a realm whose CAPTCHA provider is `recaptcha` but that has no `recaptchaSecretKey` of its own. A realm's own secret always wins. See [Self-Registration and CAPTCHA](/guides/registration-captcha).                                                                                                                                                                                                                                                   |
| `HCAPTCHA_SECRET_KEY`        | —       | No       | The same fallback for realms using `hcaptcha`.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ENFORCE_ACR_ON_FRESH_LOGIN` | off     | No       | `true` makes a fresh sign-in honour what the authorization request asks of `acr`: the login form carries `acr_values` and `claims`, and an `acr` requested as an Essential Claim (OIDC `claims` parameter) is mandatory. A sign-in that cannot meet it ends with `unmet_authentication_requirements` instead of a code at a weaker level. `acr_values` stays voluntary. Custom login themes should add the hidden fields `acr_values` and `claims` (see the built-in `login.hbs`). |

### Breached passwords

| Variable                  | Default                          | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | -------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PWNED_PASSWORDS_API_URL` | `https://api.pwnedpasswords.com` | No       | Since 0.17.0. Base URL of the Pwned Passwords range API used by a realm's `passwordBreachCheck`; Idenplane requests `{base}/range/{5-character prefix}`. Set it to a self-hosted mirror (for example one filled with Have I Been Pwned's PwnedPasswordsDownloader). Must be `https`; plain `http` only for `localhost`, `127.0.0.1` or `[::1]`. No credentials, query or fragment. An invalid value stops the server at startup. |

A mirror you configure here is trusted to be on your own network: it may be, or resolve to, a private or loopback address, which the outbound client otherwise refuses (as with `WEBHOOK_ALLOW_PRIVATE_TARGETS`, but for this one URL only). Link-local and cloud-metadata addresses are still refused, the address is pinned for the connection, and redirects are not followed. The public default keeps the strict policy. When the mirror cannot be reached, the check fails open like the public API: the password is accepted and a warning is logged. See [Breached passwords](./options.md#breached-passwords).

### Back-channel logout

| Variable                              | Default | Required | Description                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BACKCHANNEL_LOGOUT_ALLOW_LINK_LOCAL` | off     | No       | Since 0.13.0. `true` lets logout tokens go to a `backchannelLogoutUri` that is, or resolves to, a link-local or cloud-metadata address (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`, `100.100.100.200`, `192.0.0.192`). Off: such deliveries are refused and logged. Private and loopback addresses are always allowed. See [Back-Channel Logout](../guides/authentication.mdx#back-channel-logout) |

### SAML identity provider

| Variable                       | Default | Required | Description                                                                                                                                                                        |
| ------------------------------ | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SAML_REQUEST_MAX_AGE_SECONDS` | `300`   | No       | How old an AuthnRequest may be when it arrives, from its `IssueInstant`. 0 to 3600. Older requests are refused. See [Troubleshooting → SAML SSO](../troubleshooting.mdx#saml-sso). |
| `SAML_CLOCK_SKEW_SECONDS`      | `180`   | No       | How far apart a service provider's clock and Idenplane's may be. 0 to 900. A request may be this far in the future, or this much older than the maximum age.                       |

An invalid value falls back to the default. Each accepted AuthnRequest ID is remembered for its service provider for the maximum age plus the skew, so a request can be accepted once. Fix clock drift with NTP rather than by raising the skew.

## In-process cache

Every Idenplane process keeps in memory what most requests read:

- realms, clients, signing keys (JWKS) and CORS origins;
- what a token says about its user: the profile, roles (direct and through groups) and custom-attribute claims;
- each realm's scope mappers;
- the list of revoked token ids, and which sessions still exist.

Issuing a client-credentials token, verifying one, or reading discovery and JWKS therefore doesn't query the database each time.

The database keeps those copies current. Triggers on the tables behind them (realms, clients, signing keys, users, roles, groups and their memberships, custom attributes, client scopes and mappers, revoked tokens, sessions) send a PostgreSQL notification whenever something the cache holds changes, and each process drops what changed as soon as it hears it. This works however the change was made (Admin API, import, SQL by hand), and on every replica. Each process holds one extra database connection for this. If that connection drops, the process reads from the database until it is back, and then starts with an empty cache. A missed notification therefore never leaves stale data behind.

| Variable   | Default | Required | Description                                   |
| ---------- | ------- | -------- | --------------------------------------------- |
| `CACHE_L1` | on      | No       | Set to `off` to disable the in-process cache. |

Set `CACHE_L1=off` when Idenplane reaches PostgreSQL through a connection pooler in **transaction** mode, such as PgBouncer with `pool_mode = transaction`. `LISTEN` appears to work there, but notifications are never delivered. Session mode, or a direct connection, is fine. The cache is also off when the database is not PostgreSQL.

With Redis configured, the same notifications also delete the shared Redis entries.

### Using every CPU

By default an Idenplane container runs one Node.js process, which uses about one CPU however many the container has. To use them all, set `WEB_CONCURRENCY`. The container then starts a small primary process, which runs one worker per CPU. The workers share the port, and everything they must agree on goes through PostgreSQL: caches, scheduled jobs, live session events and plugin state. The primary restarts a worker that crashes. If workers keep failing at startup, it stops the container with the workers' error, rather than retrying for ever.

| Variable          | Default | Required | Description                                                   |
| ----------------- | ------- | -------- | ------------------------------------------------------------- |
| `WEB_CONCURRENCY` | `1`     | No       | `auto` for one worker per usable CPU, or a number of workers. |

"Usable" means the CPUs the container may actually use: its cpuset (`--cpuset-cpus`) and its CPU quota (`--cpus`, or a Kubernetes `resources.limits.cpu`), whichever is smaller. A pod limited to 2 CPUs on a 64-core node runs 2 workers, not 64.

Allow memory for each worker process. The following budgets apply to the whole container.

- **Argon2 concurrency:** one hash at a time per usable CPU, across all workers.
- **Database pool:** about `2 × CPUs + 1` connections in total, but at least 5 per worker.
- **Global throttle:** `THROTTLE_LIMIT` per container without Redis. With `REDIS_URL` set, all workers and containers count together.

Each process also keeps two connections of its own, the cache-invalidation listener and the leader lock. A container with _N_ workers therefore uses up to its pool plus 2 × _N_ connections. Size PostgreSQL's `max_connections` for all your containers together.

### Scheduled jobs with several instances

Some scheduled jobs must run once per tick across all instances, not once per instance: risk re-evaluation, step-up and termination checks, trust decay and credential rotation. The instances elect one of themselves to run them. The leader holds a PostgreSQL advisory lock on a connection of its own. If it stops or loses that connection, another instance takes over within about 15 seconds. Cleanup jobs and webhook delivery run on every instance; they are safe to.

Live session events (`/realms/{realm}/session-events` WebSockets) are fanned out through PostgreSQL `NOTIFY`, so a client gets them whichever instance it is connected to.

| Variable          | Default | Required | Description                                                                                                                                    |
| ----------------- | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `LEADER_ELECTION` | on      | No       | Set to `off` to make every instance run every job (a single instance, or a connection pooler in transaction mode, which cannot hold the lock). |

### Instance usage

The [Instance Usage API](/api/usage) records one row per active user and month (month, realm id, user id). It keeps them for a limited time, so the ids of deleted users are not kept for ever.

| Variable                          | Default | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `USAGE_ACTIVITY_RETENTION_MONTHS` | `13`    | No       | Whole months of monthly activity kept before the current month; older months are deleted every hour by the scheduled-job leader, in small batches. `1` to `1200`, or `off` to keep every month. The current and the previous month are never deleted. Any other value stops the server at startup. The default keeps the last closed month and the same month a year earlier. A pruned month is reported with `period.pruned: true`. |

---

## Metrics and tracing

See [Observability](../deployment/observability.md) for what is measured and traced.

| Variable                      | Default                 | Required | Description                                                                                                                                                                       |
| ----------------------------- | ----------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `METRICS_TOKEN`               | —                       | No       | Bearer token for `GET /metrics`, which reads the Prometheus metrics and nothing else. At least 32 characters, or the server stops at startup. Unset: `/metrics` answers `404` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | —                       | No       | OTLP/HTTP base URL of an OpenTelemetry collector. Setting it turns tracing on                                                                                                     |
| `TRACING_ENABLED`             | —                       | No       | `true` turns tracing on without an endpoint (`http://localhost:4318`); `false` keeps it off                                                                                      |
| `OTEL_SERVICE_NAME`           | `idenplane`             | No       | `service.name` of the spans                                                                                                                                                       |
| `OTEL_TRACES_SAMPLER`         | `parentbased_always_on` | No       | Sampler; with `OTEL_TRACES_SAMPLER_ARG` for the ratio samplers. The other `OTEL_*` variables are listed on the Observability page                                              |

---

## Redis (Optional)

Redis is optional. With more than one instance it shares the cache, the revoked-token list and the rate-limit counters between them. Sessions are always stored in PostgreSQL.

### Basic Configuration

| Variable    | Default | Required | Description                                                        |
| ----------- | ------- | -------- | ------------------------------------------------------------------ |
| `REDIS_URL` | —       | No       | Redis connection string. If not set, Idenplane runs without Redis. |

```bash
# Basic Redis connection
REDIS_URL=redis://localhost:6379

# With password
REDIS_URL=redis://:password@localhost:6379

# With TLS
REDIS_URL=rediss://localhost:6379
```

### Redis Sentinel (High Availability)

A configured Redis connection retries indefinitely, with a delay capped at five seconds. While it reconnects, the server uses its PostgreSQL and in-memory fallbacks and continues to pass readiness. The health response reports `details.redis.degraded: true` during the outage.

For Redis Sentinel deployments, keep `REDIS_URL` set. Sentinel discovers the data node address. The URL supplies the data-node username, password, TLS scheme (`rediss://` for TLS), and database number. Use percent encoding for reserved characters in the URL credentials.

| Variable                  | Default    | Description |
| ------------------------- | ---------- | ----------- |
| `REDIS_SENTINEL_HOSTS`    | —          | Comma-separated Sentinel host:port pairs. The default port is 26379. |
| `REDIS_SENTINEL_NAME`     | `mymaster` | Sentinel master name. |
| `REDIS_SENTINEL_USERNAME` | —          | Optional Sentinel ACL username. |
| `REDIS_SENTINEL_PASSWORD` | —          | Optional Sentinel password, separate from the data-node password. |
| `REDIS_SENTINEL_TLS`      | —          | Set to `true` to use TLS with the Sentinel endpoints. |

```bash
REDIS_URL=rediss://app:data-password@redis/2
REDIS_SENTINEL_HOSTS=sentinel1:26379,sentinel2:26379,sentinel3:26379
REDIS_SENTINEL_NAME=mymaster
REDIS_SENTINEL_USERNAME=monitor
REDIS_SENTINEL_PASSWORD=sentinel-password
REDIS_SENTINEL_TLS=true
```

### Session Storage

Sessions are always stored in PostgreSQL. `SESSION_STORE`, documented in earlier releases, was never read by the server and is ignored.

---

## Rate Limiting

Protect your API from abuse with configurable throttling.

This is a coarse flood guard, per client IP.

- **With Redis** (`REDIS_URL` set), it is counted in Redis: the limit holds for all containers and workers together, and the counts survive restarts. It costs one Redis round trip per request. The window is fixed: it starts with a client's first request and lasts `THROTTLE_TTL`. If Redis becomes unreachable, each container counts in memory, as without Redis, until it is back, and logs a warning: the throttle fails open rather than refusing requests it cannot count.
- **Without Redis**, it is kept in memory **per container** (split between the container's workers, if any): with three containers a client can make up to three times `THROTTLE_LIMIT` requests per window. It costs nothing per request.

The server logs at startup which of the two it uses. The limits that matter for abuse are shared by every instance through the database: the realm's rate limits (`rateLimitEnabled`, per IP, client and user), brute-force lockout, and the per-address limits on mail that a request can trigger. A verification resend or a password reset sends at most one email a minute to an account, and a magic link at most `magicLinkRateLimitPerEmail` every 15 minutes.

| Variable         | Default | Required | Description                                   |
| ---------------- | ------- | -------- | --------------------------------------------- |
| `THROTTLE_TTL`   | `60000` | No       | Time window for rate limiting in milliseconds |
| `THROTTLE_LIMIT` | `100`   | No       | Maximum requests allowed per window           |

```bash
# 1 minute window, 100 requests max (default)
THROTTLE_TTL=60000
THROTTLE_LIMIT=100

# More restrictive (30 seconds, 20 requests)
THROTTLE_TTL=30000
THROTTLE_LIMIT=20

# Less restrictive (5 minutes, 500 requests)
THROTTLE_TTL=300000
THROTTLE_LIMIT=500
```

The admin API has its own per-IP limits:

| Variable                      | Default | Required | Description                                                             |
| ----------------------------- | ------- | -------- | ----------------------------------------------------------------------- |
| `ADMIN_API_KEY_RL_PER_MINUTE` | `60`    | No       | Requests authenticated with the admin API key, per client IP per minute |
| `ADMIN_API_KEY_RL_PER_HOUR`   | `1000`  | No       | The same, per hour                                                      |
| `ADMIN_IP_RL_PER_MINUTE`      | `5`     | No       | Admin console sign-in attempts per client IP per minute                 |
| `ADMIN_IP_RL_PER_HOUR`        | `50`    | No       | The same, per hour                                                      |

The [dynamic client registration](../guides/dynamic-client-registration.mdx) endpoints have a tighter one, counted like the global throttle (in Redis when it is set):

| Variable                         | Default | Required | Description                                                       |
| -------------------------------- | ------- | -------- | ----------------------------------------------------------------- |
| `CLIENT_REGISTRATION_RATE_LIMIT` | `20`    | No       | Requests per client IP per minute to each registration endpoint |

---

## Performance Tuning

| Variable                        | Default                                | Required | Description                                                                                                                                       |
| ------------------------------- | -------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_POOL_MAX`             | `max(5, ceil(2 × CPUs / workers) + 1)` | No       | Maximum PostgreSQL connections per process. With several workers or instances, the total is the sum; keep it under PostgreSQL's `max_connections` |
| `DATABASE_POOL_MIN`             | `2`                                    | No       | Connections kept open per process                                                                                                                 |
| `DATABASE_POOL_IDLE_TIMEOUT_MS` | `30000`                                | No       | Idle time before a pooled connection is closed                                                                                                    |
| `ARGON2_MAX_CONCURRENCY`        | CPUs ÷ workers (at least 1)            | No       | Password hashes computed at the same time per process; more wait in a queue                                                                       |

---

## SMS Providers

A realm's SMS settings (admin console, **SMS** tab) take precedence. When a realm leaves a provider credential empty, the server falls back to these:

| Variable                                                                          | Provider        |
| --------------------------------------------------------------------------------- | --------------- |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`                  | Twilio          |
| `VONAGE_API_KEY`, `VONAGE_API_SECRET`, `VONAGE_PHONE_NUMBER`                      | Vonage          |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `AWS_SNS_FROM_NUMBER` | AWS SNS         |
| `SMS_WEBHOOK_URL`, `SMS_WEBHOOK_HEADERS`, `SMS_WEBHOOK_TIMEOUT_MS`                | Generic webhook |

---

## Reverse Proxy / Trusted Proxies

When a proxy terminates TLS, have it overwrite `X-Forwarded-Proto` with the original scheme. Idenplane uses this header from a trusted proxy to recognise HTTPS sign-ins. It also uses `X-Forwarded-For` from trusted proxies to determine the client IP for rate limits and audit logs. With `TRUSTED_PROXIES` unset, both come from the direct connection.

### Configuration

| Variable          | Default | Required | Description                                              |
| ----------------- | ------- | -------- | -------------------------------------------------------- |
| `TRUSTED_PROXIES` | —       | No       | Comma-separated list of trusted proxy IPs or CIDR blocks |

### Examples

```bash
# Trust specific proxies
TRUSTED_PROXIES=10.0.0.1,10.0.0.2

# Trust a subnet
TRUSTED_PROXIES=172.16.0.0/12

# Trust multiple subnets and IPs
TRUSTED_PROXIES=10.0.0.1,172.16.0.0/12,192.168.1.0/24

# Trust one hop, the proxy directly in front of the app
TRUSTED_PROXIES=*
```

:::warning
Use `TRUSTED_PROXIES=*` only when a single proxy is the only way to reach Idenplane. For a chain of proxies, list their addresses or CIDRs.
:::

---

## Client Certificates (mTLS)

OAuth client authentication with TLS client certificates ([RFC 8705](https://www.rfc-editor.org/rfc/rfc8705)): `tls_client_auth` and `self_signed_tls_client_auth`. Everything is off by default; a realm must also turn on `mtlsClientAuthEnabled`. See the [mTLS client authentication guide](../guides/mtls-client-auth.mdx). A client with `tlsClientCertificateBoundAccessTokens` gets certificate-bound access tokens (RFC 8705 §3, `cnf.x5t#S256`).

The server checks these settings at startup. An unsafe or incomplete setting stops the process with an error that names the variable, even while `MTLS_ENABLED` is `false`.

| Variable                             | Default          | Description                                                                                                                                                                                                                                          |
| ------------------------------------ | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MTLS_ENABLED`                       | `false`          | Master switch. While it is off, the listener does not start and certificate headers are ignored.                                                                                                                                                     |
| `MTLS_LISTEN_PORT`                   | —                | Port of an extra HTTPS listener that asks every client for a certificate. Requires `MTLS_TLS_CERT_FILE` and `MTLS_TLS_KEY_FILE`.                                                                                                                     |
| `MTLS_LISTEN_HOST`                   | all interfaces   | Address the listener binds to.                                                                                                                                                                                                                       |
| `MTLS_TLS_CERT_FILE`                 | —                | Server certificate (PEM) for the listener.                                                                                                                                                                                                           |
| `MTLS_TLS_KEY_FILE`                  | —                | Private key (PEM) for the listener.                                                                                                                                                                                                                  |
| `MTLS_TLS_KEY_PASSPHRASE_FILE`       | —                | File that holds the key's passphrase.                                                                                                                                                                                                                |
| `MTLS_TLS_MIN_VERSION`               | `TLSv1.2`        | `TLSv1.2` or `TLSv1.3`.                                                                                                                                                                                                                              |
| `MTLS_HANDSHAKE_CA_FILE`             | —                | CA certificates named in the TLS CertificateRequest, so clients pick the right certificate. This is only a hint: the listener accepts any certificate at the handshake, and trust is decided for each realm.                                         |
| `MTLS_GLOBAL_TRUST_ANCHORS_FILE`     | —                | PEM bundle of CA certificates that realms with `mtlsTrustGlobalAnchors` trust for `tls_client_auth`, besides their own anchors. Read at startup; a missing file or a certificate that is not a CA stops the server.                                  |
| `MTLS_BASE_URL`                      | —                | `https` origin of the certificate listener (or the proxy that asks for certificates). Discovery publishes `mtls_endpoint_aliases` under it for realms with certificate authentication on. It must be `https`.                                        |
| `MTLS_PROXY_CERT_HEADER`             | —                | Header in which a TLS-terminating proxy forwards the client certificate. Requires `MTLS_TRUSTED_PROXY_CIDRS`.                                                                                                                                        |
| `MTLS_PROXY_CERT_FORMAT`             | `pem-urlencoded` | `pem-urlencoded` (one URL-encoded PEM `CERTIFICATE` block, like nginx `$ssl_client_escaped_cert`) or `rfc9440` (`:base64-DER:`, the `Client-Cert` header of RFC 9440).                                                                               |
| `MTLS_PROXY_CERT_CHAIN_HEADER`       | —                | Optional header with the intermediates, in the same format (several PEM blocks, or a comma-separated RFC 9440 list).                                                                                                                                 |
| `MTLS_TRUSTED_PROXY_CIDRS`           | —                | Comma-separated IPv4/IPv6 addresses and CIDR blocks of the proxies allowed to send the certificate headers. It is matched against the TCP peer only, never against `X-Forwarded-For`. `*`, `0.0.0.0/0` and `::/0` are refused.                       |
| `MTLS_PROXY_UNTRUSTED_HEADER_ACTION` | `reject`         | What happens when a certificate header comes from any other peer: `reject` answers `400 invalid_request`, `strip` removes the header and continues. Either way the event is logged, at most once a minute per peer.                                  |
| `MTLS_MAX_CERT_HEADER_BYTES`         | `16384`          | Largest accepted certificate header. A larger one, a repeated one, or one with more than one certificate is rejected.                                                                                                                                |
| `MTLS_MAX_CHAIN_DEPTH`               | `5`              | Most intermediates read from the handshake or the chain header, and the longest `tls_client_auth` path accepted, leaf included and trust anchor excluded (1–10).                                                                                     |
| `MTLS_AUTH_FAILURE_LIMIT_PER_MINUTE` | `20`             | Failed certificate authentications allowed per realm and certificate (`x5t#S256`) each minute. Further attempts with that certificate get `429 slow_down` with `Retry-After` until the minute ends. Counted in Redis, or in the database without it. |

The listener serves only the endpoints a client needs: discovery (`/realms/{realm}/.well-known/openid-configuration`), `token`, `token/introspect`, `revoke`, `userinfo`, `auth/device` and `certs` under `/realms/{realm}/protocol/openid-connect/`. Every other path returns 404.

```bash
# nginx terminates TLS on 10.0.0.2 and forwards the certificate
MTLS_ENABLED=true
MTLS_PROXY_CERT_HEADER=X-SSL-Client-Cert
MTLS_TRUSTED_PROXY_CIDRS=10.0.0.2/32

# or: Idenplane terminates TLS for certificate clients itself
MTLS_ENABLED=true
MTLS_LISTEN_PORT=8443
MTLS_TLS_CERT_FILE=/etc/idenplane/tls.crt
MTLS_TLS_KEY_FILE=/etc/idenplane/tls.key
MTLS_BASE_URL=https://mtls.idp.example.com:8443
```

:::warning
Only a proxy you control may set the certificate header. Make sure the proxy overwrites any copy of the header that a client sends.
:::

---

## DPoP

Sender-constrained tokens with DPoP proofs ([RFC 9449](https://www.rfc-editor.org/rfc/rfc9449)). A client that sends a `DPoP` proof gets DPoP-bound tokens; nothing needs to be turned on. See the [DPoP guide](../guides/dpop.mdx).

| Variable                     | Default | Description                                                                                                                                                                     |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DPOP_PROOF_MAX_AGE_SECONDS` | `60`    | How far a proof's `iat` may be from the server's clock, in seconds (5 to 600; any other value means the default). Also how long a proof's `jti` is remembered, and a nonce's period. |

---

## Complete Example

Here's a complete `.env` file for production:

```bash
# ─── Database ──────────────────────────────────────────────────────────────────
# PostgreSQL 16+ (the only supported database):
DATABASE_URL=postgresql://idenplane:idenplane@localhost:5432/idenplane

# ─── Server ────────────────────────────────────────────────────────────────────
PORT=3000
NODE_ENV=production
BASE_URL=https://auth.example.com
ROOT_REDIRECT_ENABLED=true

# ─── Security (REQUIRED) ───────────────────────────────────────────────────────
# REQUIRED: Set a strong, randomly generated secret before running in production.
# Generate one with: openssl rand -hex 32
# NEVER use the placeholder value in production — startup will be blocked if you do.
ADMIN_API_KEY=REPLACE_ME_WITH_A_STRONG_RANDOM_SECRET

# REQUIRED: 32-byte (or longer) key used to encrypt webhook secrets at rest
# (AES-256-GCM).  Generate one with: openssl rand -hex 32
WEBHOOK_SECRET_KEY=REPLACE_ME_WITH_A_STRONG_RANDOM_SECRET

# REQUIRED: Salt used when deriving the AES key from WEBHOOK_SECRET_KEY via
# scrypt.  Generate one with: openssl rand -hex 16
WEBHOOK_ENCRYPTION_SALT=REPLACE_ME_WITH_A_UNIQUE_RANDOM_SALT

# Only while rotating the encryption key: the old key and salt. Remove them
# once the log reports "Key rotation complete".
# WEBHOOK_SECRET_KEY_PREVIOUS=
# WEBHOOK_ENCRYPTION_SALT_PREVIOUS=

# Optional: decrypt-only keys, for a rotation without downtime, and a KMS
# that wraps the key (see "Secrets Encryption Keys").
# SECRETS_DECRYPT_KEY_1=
# SECRETS_KMS_PROVIDER=aws-kms
# SECRETS_KMS_KEY_ID=alias/idenplane-secrets

# REQUIRED on the first production start: the initial admin password
# (12+ characters). Generate one with: openssl rand -hex 16
ADMIN_PASSWORD=REPLACE_ME_WITH_A_STRONG_PASSWORD

# ─── Rate Limiting ─────────────────────────────────────────────────────────────
THROTTLE_TTL=60000
THROTTLE_LIMIT=100

# ─── Redis (optional) ──────────────────────────────────────────────────────────
# Set REDIS_URL to enable the Redis cache layer. Leave unset to run without Redis.
# REDIS_URL=redis://localhost:6379

# Redis Sentinel support (comma-separated host:port pairs)
# REDIS_SENTINEL_HOSTS=sentinel1:26379,sentinel2:26379,sentinel3:26379
# REDIS_SENTINEL_NAME=mymaster

# ─── Reverse proxy / trusted proxies ──────────────────────────────────────────
# TRUSTED_PROXIES=10.0.0.1,172.16.0.0/12
```

---

## Generating Secure Values

Use the following commands to generate secure random values:

```bash
# Generate a 32-byte random key (for ADMIN_API_KEY, WEBHOOK_SECRET_KEY)
openssl rand -hex 32

# Generate a 16-byte random salt (for WEBHOOK_ENCRYPTION_SALT)
openssl rand -hex 16
```

---

## Next Steps

<div style={{display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '1rem', marginTop: '2rem'}}>

[**Configuration Guide**](/getting-started/configuration)
Configure Idenplane for your environment

[**Installation**](/getting-started/installation)
Detailed installation instructions

[**Deployment**](/deployment/docker)
Deploy to production with Docker

</div>

---

<p align="center">
  <a href="https://idenplane.com">idenplane.com</a> &middot;
  <a href="https://github.com/idenplane/idenplane">GitHub</a> &middot;
  <a href="https://discord.gg/idenplane">Discord</a>
</p>
