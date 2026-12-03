import { CryptoService } from '../crypto/crypto.service.js';
import {
  DataKeyExpiredError,
  keyIdOf,
  parseEnvelope,
} from '../crypto/key-ring.js';
import type { KmsConfig } from '../crypto/kms/kms-config.js';
import type { KmsProvider } from '../crypto/kms/kms-provider.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { DataKeysService } from './data-keys.service.js';

const KMS_ENV = {
  SECRETS_KMS_PROVIDER: 'vault-transit',
  SECRETS_KMS_KEY_ID: 'idenplane',
  SECRETS_KMS_VAULT_ADDR: 'https://vault.example.com',
  SECRETS_KMS_VAULT_TOKEN: 'tok',
};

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

/**
 * A KMS that wraps by prefixing the key's hex with the KMS key name; it
 * can be switched off, and counts its calls.
 */
function fakeProvider(keyRef = 'idenplane', seed = 0) {
  let n = seed;
  const state = { down: false, generated: 0, unwrapped: 0 };
  const provider: KmsProvider = {
    name: 'vault-transit',
    keyRef,
    generateDataKey: async () => {
      if (state.down) throw new Error('vault is down');
      state.generated++;
      const plaintext = Buffer.alloc(32, ++n + 100);
      return { plaintext, wrapped: `${keyRef}:${plaintext.toString('hex')}` };
    },
    unwrap: async (wrapped, ref) => {
      if (state.down) throw new Error('vault is down');
      state.unwrapped++;
      const [name, hex] = wrapped.split(':');
      if (name !== ref) throw new Error('wrong key');
      return Buffer.from(hex, 'hex');
    },
  };
  return { provider, state };
}

type Row = {
  id: string;
  keyId: string;
  provider: string;
  kmsKeyRef: string;
  wrappedKey: string;
  createdAt: Date;
};

/** encryption_data_keys in memory. */
function fakeDb(rows: Row[] = []) {
  let seq = 0;
  const matches = (row: Row, where?: Partial<Row>) =>
    !where ||
    Object.entries(where).every(([k, v]) => row[k as keyof Row] === v);
  const table = {
    count: jest.fn(
      async (args?: { where?: Partial<Row> }) =>
        rows.filter((r) => matches(r, args?.where)).length,
    ),
    findMany: jest.fn(async () =>
      [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    ),
    create: jest.fn(
      async ({ data }: { data: Omit<Row, 'id' | 'createdAt'> }) => {
        const row = {
          ...data,
          id: `row-${++seq}`,
          createdAt: new Date(Date.now() + seq),
        };
        rows.push(row);
        return row;
      },
    ),
  };
  const tx = {
    $executeRawUnsafe: jest.fn(async () => 0),
    encryptionDataKey: table,
  };
  const prisma = {
    encryptionDataKey: table,
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma: prisma as unknown as PrismaService, rows, tx };
}

class TestDataKeys extends DataKeysService {
  constructor(
    prisma: PrismaService,
    crypto: CryptoService,
    private readonly fake: KmsProvider,
  ) {
    super(prisma, crypto);
  }
  protected override createProvider(_config: KmsConfig): KmsProvider {
    return this.fake;
  }
}

describe('DataKeysService', () => {
  afterEach(() => jest.useRealTimers());

  it('without a KMS changes nothing', async () => {
    const db = fakeDb();
    const crypto = new CryptoService();
    const before = crypto.currentKeyId;
    const service = new DataKeysService(db.prisma, crypto);
    await withEnv({ SECRETS_KMS_PROVIDER: undefined }, () =>
      service.onModuleInit(),
    );
    expect(crypto.currentKeyId).toBe(before);
    expect(db.tx.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(service.describe()).toBeNull();
  });

  it('creates one data key on the first start, and encrypts with it', async () => {
    const db = fakeDb();
    const kms = fakeProvider();
    const crypto = new CryptoService();
    const envKey = crypto.currentKeyId;
    const underEnv = crypto.encrypt('before');
    const service = new TestDataKeys(db.prisma, crypto, kms.provider);
    await withEnv(KMS_ENV, () => service.onModuleInit());
    service.onModuleDestroy();

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({
      provider: 'vault-transit',
      kmsKeyRef: 'idenplane',
    });
    expect(db.tx.$executeRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_xact_lock'),
    );
    // The row holds the key wrapped, and its id.
    const sealed = crypto.encrypt('after');
    expect(parseEnvelope(sealed)?.keyId).toBe(db.rows[0].keyId);
    expect(crypto.currentKeyId).not.toBe(envKey);
    expect(crypto.decrypt(sealed)).toBe('after');
    expect(crypto.decrypt(underEnv)).toBe('before');
    expect(crypto.open(underEnv)?.slot).toBe('retired');
  });

  it('a second process (or start) reuses the stored key', async () => {
    const db = fakeDb();
    const kms = fakeProvider();
    const first = new CryptoService();
    const second = new CryptoService();
    await withEnv(KMS_ENV, async () => {
      await new TestDataKeys(db.prisma, first, kms.provider).onModuleInit();
      await new TestDataKeys(db.prisma, second, kms.provider).onModuleInit();
    });
    expect(kms.state.generated).toBe(1);
    expect(second.decrypt(first.encrypt('shared'))).toBe('shared');
  });

  it('with SECRETS_KMS_ACTIVE=false, the data key only decrypts', async () => {
    const db = fakeDb();
    const kms = fakeProvider();
    const activeCrypto = new CryptoService();
    await withEnv(KMS_ENV, () =>
      new TestDataKeys(db.prisma, activeCrypto, kms.provider).onModuleInit(),
    );
    const underDataKey = activeCrypto.encrypt('v');

    const staged = new CryptoService();
    const envKey = staged.currentKeyId;
    await withEnv({ ...KMS_ENV, SECRETS_KMS_ACTIVE: 'false' }, () =>
      new TestDataKeys(db.prisma, staged, kms.provider).onModuleInit(),
    );
    expect(staged.currentKeyId).toBe(envKey);
    expect(staged.decrypt(underDataKey)).toBe('v');
    expect(staged.open(underDataKey)?.slot).toBe('retired');
  });

  it('a new KMS key gets a new data key; the old one still decrypts', async () => {
    const db = fakeDb();
    const oldKms = fakeProvider('old-key', 50);
    const crypto1 = new CryptoService();
    await withEnv({ ...KMS_ENV, SECRETS_KMS_KEY_ID: 'old-key' }, () =>
      new TestDataKeys(db.prisma, crypto1, oldKms.provider).onModuleInit(),
    );
    const underOld = crypto1.encrypt('old');

    const crypto2 = new CryptoService();
    await withEnv(KMS_ENV, () =>
      new TestDataKeys(
        db.prisma,
        crypto2,
        fakeProvider().provider,
      ).onModuleInit(),
    );
    expect(db.rows).toHaveLength(2);
    expect(crypto2.decrypt(underOld)).toBe('old');
    expect(crypto2.open(underOld)?.slot).toBe('retired');
    expect(parseEnvelope(crypto2.encrypt('new'))?.keyId).toBe(db.rows[1].keyId);
  });

  it('refuses to start when the active data key cannot be unwrapped', async () => {
    const db = fakeDb();
    const kms = fakeProvider();
    await withEnv(KMS_ENV, () =>
      new TestDataKeys(
        db.prisma,
        new CryptoService(),
        kms.provider,
      ).onModuleInit(),
    );
    kms.state.down = true;
    await expect(
      withEnv(KMS_ENV, () =>
        new TestDataKeys(
          db.prisma,
          new CryptoService(),
          kms.provider,
        ).onModuleInit(),
      ),
    ).rejects.toThrow(
      /cannot use the KMS \(vault-transit, key idenplane\): vault is down/,
    );
  });

  it('refuses a stored row whose key does not unwrap to its key id', async () => {
    const db = fakeDb([
      {
        id: 'r1',
        keyId: keyIdOf(Buffer.alloc(32, 1)),
        provider: 'vault-transit',
        kmsKeyRef: 'idenplane',
        wrappedKey: `idenplane:${Buffer.alloc(32, 2).toString('hex')}`,
        createdAt: new Date(),
      },
    ]);
    await expect(
      withEnv(KMS_ENV, () =>
        new TestDataKeys(
          db.prisma,
          new CryptoService(),
          fakeProvider().provider,
        ).onModuleInit(),
      ),
    ).rejects.toThrow(/unwrapped data key .* to a different key/);
  });

  it('refuses an invalid configuration at start, with the variable named', async () => {
    const service = new DataKeysService(fakeDb().prisma, new CryptoService());
    await expect(
      withEnv({ SECRETS_KMS_PROVIDER: 'vault-transit' }, () =>
        service.onModuleInit(),
      ),
    ).rejects.toThrow(/SECRETS_KMS_KEY_ID/);
  });

  it('unwraps again every half TTL; past the TTL without the KMS, the key stops working', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-05T09:00:00Z') });
    const db = fakeDb();
    const kms = fakeProvider();
    const crypto = new CryptoService();
    const service = new TestDataKeys(db.prisma, crypto, kms.provider);
    await withEnv({ ...KMS_ENV, SECRETS_KMS_CACHE_TTL_SECONDS: '600' }, () =>
      service.onModuleInit(),
    );
    const sealed = crypto.encrypt('v');
    expect(kms.state.unwrapped).toBe(1);

    // Half the TTL: unwrapped again, valid for another full TTL.
    await jest.advanceTimersByTimeAsync(300_000);
    expect(kms.state.unwrapped).toBe(2);

    // The KMS goes away: retries every minute, the key lasts its TTL.
    kms.state.down = true;
    await jest.advanceTimersByTimeAsync(300_000);
    expect(crypto.decrypt(sealed)).toBe('v');
    await jest.advanceTimersByTimeAsync(300_001);
    expect(() => crypto.decrypt(sealed)).toThrow(DataKeyExpiredError);
    expect(() => crypto.encrypt('w')).toThrow(DataKeyExpiredError);

    // Back: the next retry restores it.
    kms.state.down = false;
    await jest.advanceTimersByTimeAsync(60_000);
    expect(crypto.decrypt(sealed)).toBe('v');
    service.onModuleDestroy();
  });
});
