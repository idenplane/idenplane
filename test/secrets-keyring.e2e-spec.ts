import request from 'supertest';
import { createCipheriv, randomBytes, scryptSync } from 'crypto';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { CryptoService } from '../src/crypto/crypto.service';
import { parseEnvelope } from '../src/crypto/key-ring';
import type { KmsConfig } from '../src/crypto/kms/kms-config';
import type { KmsProvider } from '../src/crypto/kms/kms-provider';
import { DataKeysService } from '../src/secrets-at-rest/data-keys.service';
import {
  KEY_CHECK_ID,
  KEY_CHECK_PLAINTEXT,
  SecretsAtRestService,
  StoredSecretsKeyError,
} from '../src/secrets-at-rest/secrets-at-rest.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const KEY_VARS = [
  'WEBHOOK_SECRET_KEY',
  'WEBHOOK_ENCRYPTION_SALT',
  'WEBHOOK_SECRET_KEY_PREVIOUS',
  'WEBHOOK_ENCRYPTION_SALT_PREVIOUS',
  'SECRETS_DECRYPT_KEY_1',
  'SECRETS_DECRYPT_SALT_1',
] as const;
type KeyEnv = Partial<Record<(typeof KEY_VARS)[number], string>>;

/** A CryptoService built under exactly these key variables. */
function cryptoWith(env: KeyEnv): CryptoService {
  const saved = KEY_VARS.map((k) => [k, process.env[k]] as const);
  for (const k of KEY_VARS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  try {
    return new CryptoService();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** The key variables the test app runs with (key A). */
const A_ENV: KeyEnv = {
  WEBHOOK_SECRET_KEY: process.env['WEBHOOK_SECRET_KEY'],
  WEBHOOK_ENCRYPTION_SALT: process.env['WEBHOOK_ENCRYPTION_SALT'],
};
const RAW_A = A_ENV.WEBHOOK_SECRET_KEY ?? 'dev-webhook-secret-key-replace-me';
const SALT_A = A_ENV.WEBHOOK_ENCRYPTION_SALT ?? 'idenplane-webhook-salt';
const C_ENV: KeyEnv = {
  WEBHOOK_SECRET_KEY: 'keyring-e2e-key-c-0123456789abcdef',
  WEBHOOK_ENCRYPTION_SALT: 'keyring-e2e-salt-c',
};

/** Ciphertext as versions before key ids wrote it, under key A. */
function legacyEncrypt(plaintext: string): string {
  const key = scryptSync(RAW_A, SALT_A, 32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

/** Run `fn` with these variables set (undefined: unset), then restore. */
async function withEnv<T>(
  env: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = Object.keys(env).map((k) => [k, process.env[k]] as const);
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** A KMS in memory: "wraps" a data key by xoring it with a secret pad. */
const PAD = randomBytes(32);
const fakeKms: KmsProvider = {
  name: 'vault-transit',
  keyRef: 'keyring-e2e',
  generateDataKey: async () => {
    const plaintext = randomBytes(32);
    return {
      plaintext,
      wrapped: `vault:v1:${Buffer.from(plaintext.map((b, i) => b ^ PAD[i])).toString('base64')}`,
    };
  },
  unwrap: async (wrapped) => {
    const bytes = Buffer.from(wrapped.slice('vault:v1:'.length), 'base64');
    return Buffer.from(bytes.map((b, i) => b ^ PAD[i]));
  },
};
const KMS_ENV = {
  SECRETS_KMS_PROVIDER: 'vault-transit',
  SECRETS_KMS_KEY_ID: 'keyring-e2e',
  SECRETS_KMS_VAULT_ADDR: 'https://vault.example.test',
  SECRETS_KMS_VAULT_TOKEN: 'e2e',
};

class FakeKmsDataKeys extends DataKeysService {
  protected override createProvider(_config: KmsConfig): KmsProvider {
    return fakeKms;
  }
}

/**
 * Rotation without downtime: a key ring with decrypt-only keys
 * (SECRETS_DECRYPT_KEY_<n>), the re-encryption job (batches, dry run,
 * resumable, report), and envelope encryption with a KMS (a fake one: no
 * network). Starts and ends with everything under the test app's key A.
 */
describe('Secrets key ring and re-encryption (e2e)', () => {
  let ctx: TestContext;
  let seeded: SeededRealm;
  const REALM = 'e2e-secrets-keyring';
  const TOTP_USERS = 35;
  const BATCH = 10;

  const a = cryptoWith(A_ENV);
  const c = cryptoWith(C_ENV);
  /** C encrypts, A only decrypts: the first step of a rotation. */
  const cWithA = cryptoWith({
    ...C_ENV,
    SECRETS_DECRYPT_KEY_1: RAW_A,
    SECRETS_DECRYPT_SALT_1: SALT_A,
  });
  const sweeper = (crypto: CryptoService) =>
    new SecretsAtRestService(ctx.prisma, crypto);
  const api = () => request(ctx.app.getHttpServer());

  /** The plaintext of every secret this suite seeded, by location. */
  const expected = new Map<string, string>();

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.prisma.encryptionDataKey.deleteMany({});
    seeded = await ctx.seedTestRealm(REALM);
    const realmId = seeded.realm.id;
    await sweeper(a).run();

    const idp = await ctx.prisma.identityProvider.create({
      data: {
        realmId,
        alias: 'ring-idp',
        clientId: 'c',
        clientSecret: a.encrypt('idp-secret'),
        authorizationUrl: 'https://ring.example.test/a',
        tokenUrl: 'https://ring.example.test/t',
      },
    });
    expected.set(`idp ${idp.id}`, 'idp-secret');
    const ldap = await ctx.prisma.userFederation.create({
      data: {
        realmId,
        name: 'ring-ldap',
        connectionUrl: 'ldap://ring.example.test',
        bindDn: 'cn=x',
        // The format without key id: it belongs to the environment key.
        bindCredential: legacyEncrypt('bind-secret'),
        usersDn: 'ou=u',
      },
    });
    expected.set(`ldap ${ldap.id}`, 'bind-secret');
    const hook = await ctx.prisma.webhook.create({
      data: {
        realmId,
        url: 'https://ring.example.test/hook',
        secret: a.encrypt('hook-secret'),
      },
    });
    expected.set(`webhook ${hook.id}`, 'hook-secret');
    await ctx.prisma.user.createMany({
      data: Array.from({ length: TOTP_USERS }, (_, i) => ({
        realmId,
        username: `ring-user-${i}`,
      })),
    });
    const users = await ctx.prisma.user.findMany({
      where: { realmId, username: { startsWith: 'ring-user-' } },
    });
    await ctx.prisma.userCredential.createMany({
      data: users.map((u) => ({
        userId: u.id,
        type: 'totp',
        secretKey: a.encrypt(`seed-${u.username}`),
        verified: true,
      })),
    });
    for (const u of users)
      expected.set(`totp ${u.username}`, `seed-${u.username}`);
  }, 120_000);

  afterAll(async () => {
    // Leave every secret under the app's key A, whatever happened above.
    const dataKeys = await ctx.prisma.encryptionDataKey.findMany();
    const back = cryptoWith({
      ...A_ENV,
      SECRETS_DECRYPT_KEY_1: C_ENV.WEBHOOK_SECRET_KEY,
      SECRETS_DECRYPT_SALT_1: C_ENV.WEBHOOK_ENCRYPTION_SALT,
    });
    if (dataKeys.length > 0) {
      const loader = new FakeKmsDataKeys(ctx.prisma, back);
      await withEnv({ ...KMS_ENV, SECRETS_KMS_ACTIVE: 'false' }, () =>
        loader.onModuleInit(),
      );
      loader.onModuleDestroy();
    }
    const result = await sweeper(back).reencrypt();
    if (!result.keyCheckOnActiveKey) {
      console.error('could not move back to key A', result.remaining);
    }
    await ctx.prisma.encryptionDataKey.deleteMany({});
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  }, 120_000);

  /** Every value this suite seeded, as stored now. */
  const stored = async (): Promise<Map<string, string>> => {
    const realmId = seeded.realm.id;
    const out = new Map<string, string>();
    for (const r of await ctx.prisma.identityProvider.findMany({
      where: { realmId, alias: 'ring-idp' },
    })) {
      out.set(`idp ${r.id}`, r.clientSecret);
    }
    for (const r of await ctx.prisma.userFederation.findMany({
      where: { realmId, name: 'ring-ldap' },
    })) {
      out.set(`ldap ${r.id}`, r.bindCredential);
    }
    for (const r of await ctx.prisma.webhook.findMany({ where: { realmId } })) {
      out.set(`webhook ${r.id}`, r.secret);
    }
    for (const r of await ctx.prisma.userCredential.findMany({
      where: { user: { realmId, username: { startsWith: 'ring-user-' } } },
      include: { user: { select: { username: true } } },
    })) {
      out.set(`totp ${r.user.username}`, r.secretKey);
    }
    return out;
  };

  /** Each seeded value opens with `crypto`, to its plaintext; their key ids. */
  const keyIdsUnder = async (crypto: CryptoService): Promise<Set<string>> => {
    const ids = new Set<string>();
    for (const [what, value] of await stored()) {
      const opened = crypto.open(value);
      expect({ what, plaintext: opened?.plaintext }).toEqual({
        what,
        plaintext: expected.get(what),
      });
      ids.add(opened!.keyId);
    }
    return ids;
  };

  /**
   * Nothing left but values no key opens. The database is shared with the
   * other suites: one may have left such a value; this suite's own values
   * are checked one by one (keyIdsUnder).
   */
  const expectNothingMovableLeft = (result: {
    remaining: Record<string, Record<string, number>>;
  }) => {
    const movable = Object.entries(result.remaining).flatMap(
      ([table, counts]) =>
        Object.keys(counts)
          .filter((key) => key !== 'unreadable')
          .map((key) => `${table} ${key}`),
    );
    expect(movable).toEqual([]);
  };

  const keyCheck = async () =>
    (
      await ctx.prisma.encryptionKeyCheck.findUniqueOrThrow({
        where: { id: KEY_CHECK_ID },
      })
    ).keyCheck;

  it('starts with everything under key A', async () => {
    expect(await keyIdsUnder(a)).toEqual(new Set([a.currentKeyId]));
  });

  // While everything is under the app's own key.
  describe('admin API', () => {
    it('lists the keys by id, never key material', async () => {
      const res = await api()
        .get('/admin/secrets/keys')
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(200);
      expect(res.body.activeKeyId).toBe(a.currentKeyId);
      expect(res.body.keys[0]).toMatchObject({
        id: a.currentKeyId,
        role: 'active',
        source: 'env',
        label: 'WEBHOOK_SECRET_KEY',
      });
      expect(res.body.kms).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain(RAW_A);
    });

    it('runs a dry run in the background and reports it', async () => {
      const started = await api()
        .post('/admin/secrets/reencrypt')
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ dryRun: true, batchSize: 500 })
        .expect(202);
      expect(started.body).toMatchObject({ status: 'running', dryRun: true });

      const deadline = Date.now() + 60_000;
      let state = started.body;
      while (state.status === 'running' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
        state = (
          await api()
            .get('/admin/secrets/reencrypt')
            .set('x-admin-api-key', TEST_ADMIN_API_KEY)
            .expect(200)
        ).body;
      }
      expect(state.status).toBe('completed');
      expect(state.result.activeKeyId).toBe(a.currentKeyId);
      expect(state.result.rewritten).toEqual({});
      expect(
        state.result.values['user_credentials']['active'],
      ).toBeGreaterThanOrEqual(TOTP_USERS);
      expect(state.result.keyCheckOnActiveKey).toBe(true);
      // Kept in the database, so every instance reports the same job.
      const row = await ctx.prisma.secretsReencryptJob.findUniqueOrThrow({
        where: { id: 'current' },
      });
      expect(row.status).toBe('completed');
    });

    it('refuses a batch size out of bounds', async () => {
      await api()
        .post('/admin/secrets/reencrypt')
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ batchSize: 5 })
        .expect(400);
    });

    it('is refused without admin credentials', async () => {
      await api().get('/admin/secrets/keys').expect(401);
      await api().post('/admin/secrets/reencrypt').send({}).expect(401);
    });
  });

  it('with C active and A decrypt-only, the start-up sweep reads everything and moves nothing', async () => {
    const before = await stored();
    const result = await sweeper(cWithA).run();
    expect(result.rotated).toBe(false);
    expect(await stored()).toEqual(before);
    // Old values read with the ring; new ones are written under C.
    expect(await keyIdsUnder(cWithA)).toEqual(new Set([a.currentKeyId]));
    expect(parseEnvelope(cWithA.encrypt('x'))?.keyId).toBe(c.currentKeyId);
  });

  it('a dry run reports what is still under A, and writes nothing', async () => {
    const before = await stored();
    const checkBefore = await keyCheck();
    const result = await sweeper(cWithA).reencrypt({
      dryRun: true,
      batchSize: BATCH,
    });
    expect(await stored()).toEqual(before);
    expect(await keyCheck()).toBe(checkBefore);
    expect(result.dryRun).toBe(true);
    expect(result.activeKeyId).toBe(c.currentKeyId);
    expect(result.rewritten).toEqual({});
    expect(result.keyCheckOnActiveKey).toBe(false);
    const underA = (table: string) =>
      result.remaining[table]?.[a.currentKeyId] ?? 0;
    expect(underA('identity_providers')).toBeGreaterThanOrEqual(1);
    expect(underA('user_federations')).toBeGreaterThanOrEqual(1);
    expect(underA('webhooks')).toBeGreaterThanOrEqual(1);
    expect(underA('user_credentials')).toBeGreaterThanOrEqual(TOTP_USERS);
  });

  it('an interrupted job leaves every value readable, and the next run continues', async () => {
    let batches = 0;
    await expect(
      sweeper(cWithA).reencrypt({
        batchSize: BATCH,
        onProgress: (phase, step) => {
          if (phase === 'rewrite' && step === 'user_credentials') {
            if (++batches === 2) throw new Error('interrupted');
          }
        },
      }),
    ).rejects.toThrow('interrupted');
    const ids = await keyIdsUnder(cWithA);
    // The configuration tables moved first; at most two batches of TOTP
    // seeds did: both keys in use, every value readable.
    expect(ids).toEqual(new Set([a.currentKeyId, c.currentKeyId]));
    // The key check stays under A until nothing is left there.
    expect(a.open(await keyCheck())?.plaintext).toBe(KEY_CHECK_PLAINTEXT);

    const result = await sweeper(cWithA).reencrypt({ batchSize: BATCH });
    expectNothingMovableLeft(result);
    expect(result.keyCheckOnActiveKey).toBe(true);
    // What the first run moved is skipped now.
    expect(result.rewritten['identity_providers']).toBeUndefined();
    expect(result.rewritten['webhooks']).toBeUndefined();
    expect(result.rewritten['user_credentials']).toBeGreaterThan(0);
    expect(await keyIdsUnder(c)).toEqual(new Set([c.currentKeyId]));
    expect(c.decrypt(await keyCheck())).toBe(KEY_CHECK_PLAINTEXT);
  });

  it('C alone starts now; A alone no longer does', async () => {
    await expect(sweeper(c).run()).resolves.toMatchObject({ encrypted: {} });
    await expect(sweeper(a).run()).rejects.toThrow(StoredSecretsKeyError);
  });

  describe('with a KMS (fake, in memory)', () => {
    /** A process with the KMS configured on top of key C. */
    const kmsProcess = async (active = true) => {
      const crypto = cryptoWith(C_ENV);
      const loader = new FakeKmsDataKeys(
        ctx.prisma as unknown as PrismaService,
        crypto,
      );
      await withEnv(
        { ...KMS_ENV, SECRETS_KMS_ACTIVE: active ? 'true' : 'false' },
        () => loader.onModuleInit(),
      );
      loader.onModuleDestroy();
      return crypto;
    };

    it('the first start creates one data key, wrapped; every process uses it', async () => {
      const [p1, p2] = await Promise.all([kmsProcess(), kmsProcess()]);
      const rows = await ctx.prisma.encryptionDataKey.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        provider: 'vault-transit',
        kmsKeyRef: 'keyring-e2e',
      });
      expect(rows[0].wrappedKey.startsWith('vault:v1:')).toBe(true);
      expect(p1.currentKeyId).toBe(rows[0].keyId);
      expect(p2.decrypt(p1.encrypt('shared'))).toBe('shared');
      // C still reads everything, as a decrypt-only key.
      expect(await keyIdsUnder(p1)).toEqual(new Set([c.currentKeyId]));
    });

    it('the job moves every secret under the data key; without the KMS they cannot be read', async () => {
      const crypto = await kmsProcess();
      const result = await sweeper(crypto).reencrypt({ batchSize: BATCH });
      expect(result.activeKeyId).toBe(crypto.currentKeyId);
      expectNothingMovableLeft(result);
      expect(result.keyCheckOnActiveKey).toBe(true);
      expect(await keyIdsUnder(crypto)).toEqual(new Set([crypto.currentKeyId]));
      // Another process with the KMS starts and reads them.
      const other = await kmsProcess();
      await expect(sweeper(other).run()).resolves.toMatchObject({
        encrypted: {},
      });
      // Without it, the start refuses and names the key.
      await expect(sweeper(c).run()).rejects.toThrow(
        new RegExp(`key ${crypto.currentKeyId}.*SECRETS_KMS_PROVIDER`),
      );
    });

    it('with SECRETS_KMS_ACTIVE=false, the data key only decrypts: the way back to C', async () => {
      const crypto = await kmsProcess(false);
      expect(crypto.currentKeyId).toBe(c.currentKeyId);
      const result = await sweeper(crypto).reencrypt({ batchSize: BATCH });
      expectNothingMovableLeft(result);
      expect(await keyIdsUnder(c)).toEqual(new Set([c.currentKeyId]));
      await expect(sweeper(c).run()).resolves.toBeDefined();
    });
  });
});
