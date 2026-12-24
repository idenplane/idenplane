---
id: secrets-encryption-keys
title: Secrets Encryption Keys
sidebar_position: 5
description: Rotate the key that encrypts stored secrets without downtime, re-encrypt every secret with an admin-triggered job, and keep the key in AWS KMS or HashiCorp Vault Transit with envelope encryption.
---

# Secrets Encryption Keys

Idenplane encrypts every secret it must read back later (signing keys, SAML identity providers' SP encryption keys, identity provider and LDAP secrets, SMTP and provider credentials, audit stream headers, SSO connection secrets, webhook secrets, TOTP seeds, SMS phone numbers, NHI private keys) with AES-256-GCM. [Production → Encryption at rest](production.md#encryption-at-rest) lists them all. This page covers the keys:

- **the key ring**: one _active_ key encrypts; any number of _decrypt-only_ keys still read what they encrypted, so a key is replaced without downtime;
- **the re-encryption job**: an admin moves every stored secret to the active key, in batches, while the server runs;
- **an external KMS** (optional): AWS KMS or HashiCorp Vault Transit wraps the key that encrypts the secrets (envelope encryption).

Every encrypted value starts with `ek1.` and the 8-character id of its key (derived from the key, never the key itself), so Idenplane knows which key opens it. Values written before 0.8 have no key id; they belong to `WEBHOOK_SECRET_KEY` and keep working.

## The keys

| Key                         | Configured with                                                                                                      | Role                                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment key             | `WEBHOOK_SECRET_KEY` + `WEBHOOK_ENCRYPTION_SALT`                                                                     | Active, unless a KMS data key is. Always required: it also keys the hashes of one-time codes.                                                 |
| Decrypt-only keys           | `SECRETS_DECRYPT_KEY_<n>` + `SECRETS_DECRYPT_SALT_<n>` (n = 1, 2, …; the salt defaults to `WEBHOOK_ENCRYPTION_SALT`) | Read values under them; never encrypt.                                                                                                        |
| KMS data key                | `SECRETS_KMS_PROVIDER` and the variables below                                                                       | Active when a KMS is configured (`SECRETS_KMS_ACTIVE`, default `true`); the environment key then decrypts only.                               |
| Previous key (older method) | `WEBHOOK_SECRET_KEY_PREVIOUS` + `WEBHOOK_ENCRYPTION_SALT_PREVIOUS`                                                   | Decrypts; every start moves all values from it, before serving. See [the stop-and-start rotation](production.md#rotating-the-encryption-key). |

A start with decrypt-only keys does not move anything: it checks that some configured key opens the `encryption_key_check` row (or refuses to start, writing nothing) and encrypts any secret still stored in plaintext. Values under a decrypt-only key stay where they are until you run the re-encryption job.

To see what is configured, as a super-admin of the master realm, with the admin API key, or with a [scoped admin API key](../security/scoped-admin-api-keys.md) for all realms with `admin-accounts:read` (starting the job below needs `admin-accounts:write`):

```bash
curl https://idp.example.com/admin/secrets/keys -H "x-admin-api-key: $ADMIN_API_KEY"
```

```json
{
  "activeKeyId": "9c1e04d2",
  "keys": [
    {
      "id": "9c1e04d2",
      "role": "active",
      "source": "env",
      "label": "WEBHOOK_SECRET_KEY"
    },
    {
      "id": "3fa86b10",
      "role": "decrypt-only",
      "source": "env",
      "label": "SECRETS_DECRYPT_KEY_1"
    }
  ],
  "kms": null,
  "dataKeys": []
}
```

## Rotating the key without downtime

Every pod must always be able to read every value, including those written by pods on the other side of a rolling update. So the new key is made known everywhere before it encrypts anything.

1. **Back up** the database and the current `WEBHOOK_SECRET_KEY` and `WEBHOOK_ENCRYPTION_SALT`.
2. **Generate the new key** (`openssl rand -hex 32`, and `openssl rand -hex 16` for a new salt).
3. **Roll out the new key as decrypt-only**: `SECRETS_DECRYPT_KEY_1` = new key, `SECRETS_DECRYPT_SALT_1` = new salt. Nothing is encrypted with it yet; every pod can now read it.
4. **Roll out the swap**: `WEBHOOK_SECRET_KEY` / `WEBHOOK_ENCRYPTION_SALT` = new, `SECRETS_DECRYPT_KEY_1` / `SECRETS_DECRYPT_SALT_1` = old. New writes use the new key; old and new pods read both.
5. **Run the re-encryption job** (below) until it reports nothing left.
6. **Remove `SECRETS_DECRYPT_KEY_1` and `SECRETS_DECRYPT_SALT_1`** and roll out. Keep the old key with the backups taken before step 5: they need it.

With a single instance, or if a short outage is fine, steps 3 and 4 can be one restart with the new key active and the old one decrypt-only.

One-time codes (email and SMS) and custom-flow sign-in links are hashed with `WEBHOOK_SECRET_KEY`. Those issued before step 4 stop matching, and users request a new one. The per-phone and per-IP SMS sending limits start a new window.

## The re-encryption job

Remote key inventory, re-encryption and status checks are API-only by design, with no admin console screen for this rare, high-impact work during planned key rotation or incident response.

The job moves every stored secret that is not under the active key (under a decrypt-only key, the previous key, or still in plaintext) to the active key. It runs in the background on the instance that receives the request:

```bash
# What would move: counts per table and key id, nothing written
curl -X POST https://idp.example.com/admin/secrets/reencrypt \
  -H "x-admin-api-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
  -d '{"dryRun": true}'

# Move everything
curl -X POST https://idp.example.com/admin/secrets/reencrypt \
  -H "x-admin-api-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
  -d '{"batchSize": 2000}'

# Progress and result
curl https://idp.example.com/admin/secrets/reencrypt -H "x-admin-api-key: $ADMIN_API_KEY"
```

```json
{
  "status": "completed",
  "dryRun": false,
  "startedBy": "admin-api-key",
  "startedAt": "2027-01-05T09:00:00.000Z",
  "finishedAt": "2027-01-05T09:00:41.000Z",
  "progress": {
    "phase": "verify",
    "step": "nhi_credentials",
    "transactions": 58
  },
  "result": {
    "activeKeyId": "3fa86b10",
    "rewritten": {
      "realm_signing_keys": 12,
      "identity_providers": 4,
      "user_credentials": 51220
    },
    "remaining": {},
    "values": {
      "realm_signing_keys": { "active": 12 },
      "user_credentials": { "active": 51220 }
    },
    "unreadable": [],
    "keyCheckOnActiveKey": true
  }
}
```

- **Batches.** The configuration tables are rewritten in one transaction; TOTP and SMS factors and NHI keys in batches of `batchSize` rows (10 to 10,000, default 2,000), each batch in its own transaction. Each value is rewritten only if it did not change since it was read, so a secret an admin edits meanwhile is never overwritten.
- **Resumable.** Values already under the active key are skipped. If the job is interrupted (a restart, a deploy), start it again: it continues where it stopped.
- **The report.** After rewriting, the job reads everything again: `result.remaining` lists, per table and key id, the values not under the active key. Empty means every decrypt-only key can be removed. `unreadable` names values no configured key opens (table, row id, field); they are left as they are. Set each of them again in the admin console.
- **The key check row** moves to the active key once nothing but unreadable values is left (`keyCheckOnActiveKey`). Until then, a start without the old key is refused.
- **Any instance reports it.** The job's state is kept in the database (table `secrets_reencrypt_jobs`), so `GET /admin/secrets/reencrypt` answers the same on every replica, and `instance` names the one running it (host name and process id). One job runs at a time across the cluster: starting another while one runs is `409`. The running instance saves its progress at least every 15 seconds; if it stops doing so for two minutes (the instance died), the job is reported as `failed` and can be started again, where it continues since the job is resumable.
- **Not covered:** short-lived state, such as a pending SMS enrolment, is not moved; it expires within minutes.

### From the command line

The same job runs in the foreground from the server's container or install directory, without the admin API:

```bash
# What would move
npm run secrets:reencrypt -- --dry-run

# Move everything
npm run secrets:reencrypt -- --batch-size 2000

# In a container
docker exec -it idenplane npm run secrets:reencrypt -- --dry-run
```

It uses the server's environment (`DATABASE_URL`, the keys and the KMS settings), prints the job's final state as JSON, and exits `0` when the job completed, `1` when it failed, `2` on a bad argument and `3` when a job is already running. It is recorded like a job started through the API, with `startedBy` `cli`, so `GET /admin/secrets/reencrypt` shows it too. Running it does not need the server to be stopped.

The job needs the `encryption_key_check` row, which every start writes; on a database where encryption at rest has never run, start the server once first.

## Envelope encryption with a KMS

With `SECRETS_KMS_PROVIDER` set, the secrets are encrypted with a **data key**, a random 256-bit AES key. The KMS key wraps it; the database keeps only the wrapped data key, in the `encryption_data_keys` table, and each process keeps the unwrapped key in memory for `SECRETS_KMS_CACHE_TTL_SECONDS` at most, unwrapping it again every half of that. A database dump alone, with or without `WEBHOOK_SECRET_KEY`, does not open secrets stored under the data key: that needs the KMS.

- The first start with a KMS key creates its data key, once for the whole cluster (under a database lock).
- Changing `SECRETS_KMS_KEY_ID` creates a new data key for the new KMS key at the next start. Older data keys still decrypt, as long as the KMS still unwraps them; move their values with the re-encryption job.
- If the KMS cannot be reached at start, the start fails. If it becomes unreachable later, the keys in memory keep working until their TTL runs out, while Idenplane retries every minute; after that, reading or writing a secret fails until the KMS is back. Revoking access to the KMS key therefore takes effect within the TTL.
- `WEBHOOK_SECRET_KEY` stays required: it decrypts the values written before the KMS was configured, and keys the hashes of one-time codes.

| Variable                        | Default           | Meaning                                                                                 |
| ------------------------------- | ----------------- | --------------------------------------------------------------------------------------- |
| `SECRETS_KMS_PROVIDER`          | —                 | `aws-kms` or `vault-transit`. Unset: no KMS.                                            |
| `SECRETS_KMS_KEY_ID`            | —                 | AWS: key id, key ARN or `alias/<name>`. Vault: the transit key name.                    |
| `SECRETS_KMS_ACTIVE`            | `true`            | `false`: the data key is created and decrypts, but `WEBHOOK_SECRET_KEY` still encrypts. |
| `SECRETS_KMS_CACHE_TTL_SECONDS` | `3600`            | How long an unwrapped data key may be used, 60 to 604800.                               |
| `SECRETS_KMS_AWS_REGION`        | `AWS_REGION`      | Region of the AWS KMS key.                                                              |
| `SECRETS_KMS_AWS_ENDPOINT`      | —                 | Optional endpoint, e.g. a VPC endpoint.                                                 |
| `SECRETS_KMS_VAULT_ADDR`        | `VAULT_ADDR`      | URL of Vault; `https` in production.                                                    |
| `SECRETS_KMS_VAULT_TOKEN`       | `VAULT_TOKEN`     | A token allowed to use the transit key.                                                 |
| `SECRETS_KMS_VAULT_TOKEN_FILE`  | —                 | Instead of a token: a file holding one (as Vault Agent writes it), read on every call.  |
| `SECRETS_KMS_VAULT_MOUNT`       | `transit`         | Mount path of the transit secrets engine.                                               |
| `SECRETS_KMS_VAULT_NAMESPACE`   | `VAULT_NAMESPACE` | Vault Enterprise namespace.                                                             |

Every variable is checked at start. A wrong or missing one stops the start with a message naming it, and a `SECRETS_KMS_*` variable set without `SECRETS_KMS_PROVIDER` is refused rather than ignored.

### AWS KMS

Create a symmetric encryption key. The server needs `kms:GenerateDataKey` and `kms:Decrypt` on it, both called with the encryption context `idenplane:purpose = secrets-at-rest` (visible in CloudTrail):

```json
{
  "Effect": "Allow",
  "Action": ["kms:GenerateDataKey", "kms:Decrypt"],
  "Resource": "arn:aws:kms:eu-west-1:111122223333:key/<key-id>",
  "Condition": {
    "StringEquals": {
      "kms:EncryptionContext:idenplane:purpose": "secrets-at-rest"
    }
  }
}
```

Credentials come from the AWS SDK's default chain: IRSA on EKS (annotate the service account), ECS task roles, EC2 instance profiles, or `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`. The AWS SDK (`@aws-sdk/client-kms`) is an optional dependency: the official image includes it, and it is loaded only when `SECRETS_KMS_PROVIDER=aws-kms`.

```bash
SECRETS_KMS_PROVIDER=aws-kms
SECRETS_KMS_KEY_ID=alias/idenplane-secrets
SECRETS_KMS_AWS_REGION=eu-west-1
```

### HashiCorp Vault Transit

Idenplane calls Vault's HTTP API directly (no client library). Create the key and a policy:

```bash
vault secrets enable transit
vault write -f transit/keys/idenplane
vault policy write idenplane-secrets - <<'EOF'
path "transit/datakey/plaintext/idenplane" { capabilities = ["update"] }
path "transit/decrypt/idenplane"           { capabilities = ["update"] }
EOF
```

```bash
SECRETS_KMS_PROVIDER=vault-transit
SECRETS_KMS_KEY_ID=idenplane
SECRETS_KMS_VAULT_ADDR=https://vault.example.com:8200
SECRETS_KMS_VAULT_TOKEN_FILE=/vault/secrets/token
```

Rotating the transit key in Vault (`vault write -f transit/keys/idenplane/rotate`) needs nothing from Idenplane: Vault still unwraps data keys wrapped by older versions of the transit key.

### Moving to a KMS without downtime

1. Roll out the KMS configuration with `SECRETS_KMS_ACTIVE=false`. The first pod creates the data key; every pod loads it, but `WEBHOOK_SECRET_KEY` still encrypts.
2. Roll out `SECRETS_KMS_ACTIVE=true`: the data key encrypts, and every pod can read what any other pod writes.
3. Run the re-encryption job until it reports nothing left.

Without step 1, pods of the old configuration cannot read what the new pods write until the rollout ends.

**Moving off the KMS** is the same in reverse: set `SECRETS_KMS_ACTIVE=false` (the data key decrypts only, `WEBHOOK_SECRET_KEY` encrypts), run the job, then remove the KMS variables.

## Helm

The chart has the same settings:

```yaml
secrets:
  # Step 4 of a rotation: the old key, decrypt-only.
  decryptKeys:
    - key: '<the old WEBHOOK_SECRET_KEY>'
      salt: '<the old WEBHOOK_ENCRYPTION_SALT>'

secretsKms:
  provider: aws-kms
  keyId: alias/idenplane-secrets
  aws:
    region: eu-west-1

serviceAccount:
  annotations:
    eks.amazonaws.com/role-arn: arn:aws:iam::111122223333:role/idenplane
```

`secrets.decryptKeys` becomes `SECRETS_DECRYPT_KEY_<n>` / `SECRETS_DECRYPT_SALT_<n>` in the chart's keys Secret; with `secrets.existingSecret`, add those keys to your Secret instead. For Vault, set `secretsKms.vault.address` and either `secrets.SECRETS_KMS_VAULT_TOKEN` or `secretsKms.vault.tokenFile`. With `networkPolicy.enabled`, add an egress rule to the KMS endpoint.
