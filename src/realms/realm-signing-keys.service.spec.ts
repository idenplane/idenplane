import { ConflictException, NotFoundException } from '@nestjs/common';
import { RealmSigningKeysService } from './realm-signing-keys.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';

interface Row {
  realmId: string;
  kid: string;
  algorithm: string;
  publicKey: string;
  privateKey: string;
  active: boolean;
  createdAt: Date;
  activatesAt: Date | null;
}

/** The realm, with rotation on and the default lifetimes. */
const REALM = {
  id: 'r1',
  name: 'acme',
  signingKeyRotationDays: 90,
  signingKeyPrePublishHours: 24,
  signingKeyRetainDays: 0,
  accessTokenLifespan: 300,
  refreshTokenLifespan: 1800,
  ssoSessionMaxLifespanRememberMe: 2592000,
  impersonationMaxDuration: 1800,
};

/** Just enough of Prisma over an in-memory realm_signing_keys table. */
function fakePrisma() {
  const rows: Row[] = [];
  let clock = 1_000;
  const match = (r: Row, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') {
        return (v as Record<string, unknown>[]).some((w) => match(r, w));
      }
      const val = (r as unknown as Record<string, unknown>)[k];
      if (v && typeof v === 'object' && 'not' in v)
        return val !== (v as { not: unknown }).not;
      return val === v;
    });
  // Active first, then newest first (PUBLISHED_KEY_ORDER).
  const newestFirst = (a: Row, b: Row) =>
    Number(b.active) - Number(a.active) ||
    b.createdAt.getTime() - a.createdAt.getTime();
  const pick = (r: Row, select?: Record<string, boolean>) =>
    select
      ? Object.fromEntries(
          Object.keys(select).map((k) => [
            k,
            (r as unknown as Record<string, unknown>)[k],
          ]),
        )
      : r;
  const realmSigningKey = {
    create: jest.fn(
      async ({
        data,
      }: {
        data: Omit<Row, 'active' | 'createdAt' | 'activatesAt'>;
      }) => {
        const row = {
          active: true,
          activatesAt: null,
          createdAt: new Date(clock++),
          ...data,
        } as Row;
        rows.push(row);
        return row;
      },
    ),
    findMany: jest.fn(
      async ({
        where,
        select,
      }: {
        where: Record<string, unknown>;
        select?: Record<string, boolean>;
      }) =>
        rows
          .filter((r) => match(r, where))
          .sort(newestFirst)
          .map((r) => pick(r, select)),
    ),
    findFirst: jest.fn(
      async ({
        where,
        select,
      }: {
        where: Record<string, unknown>;
        select?: Record<string, boolean>;
      }) => {
        const r = rows.filter((x) => match(x, where)).sort(newestFirst)[0];
        return r ? pick(r, select) : null;
      },
    ),
    deleteMany: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        const gone = rows.filter((r) => match(r, where));
        for (const g of gone) rows.splice(rows.indexOf(g), 1);
        return { count: gone.length };
      },
    ),
  };
  const prisma = {
    realm: {
      findUnique: jest.fn(
        async ({ where }: { where: { name?: string; id?: string } }) =>
          where.name === 'acme' || where.id === 'r1' ? REALM : null,
      ),
    },
    realmSigningKey,
    // The clients that choose an algorithm, for retiring an algorithm's key.
    client: {
      findMany: jest.fn(
        async ({ where }: { where: { OR: Record<string, string>[] } }) =>
          clients
            .filter((c) =>
              where.OR.some((w) =>
                Object.entries(w).every(
                  ([k, v]) => (c as Record<string, unknown>)[k] === v,
                ),
              ),
            )
            .map((c) => ({ clientId: c.clientId })),
      ),
    },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ realmSigningKey }),
    ),
  };
  const clients: Array<{
    clientId: string;
    idTokenSignedResponseAlg?: string;
    accessTokenSignedResponseAlg?: string;
  }> = [];
  return { prisma, rows, clients };
}

describe('RealmSigningKeysService', () => {
  const crypto = new CryptoService();
  const jwk = new JwkService();
  let db: ReturnType<typeof fakePrisma>;
  let service: RealmSigningKeysService;

  beforeEach(async () => {
    db = fakePrisma();
    service = new RealmSigningKeysService(db.prisma as any, crypto, jwk);
    // The realm's first key, as realm creation makes it.
    await db.prisma.realmSigningKey.create({
      data: {
        realmId: 'r1',
        ...signingKeySecrets.createData(crypto, await jwk.generateRsaKeyPair()),
      },
    });
  });

  it('lists the published keys, the current one first, without key material', async () => {
    const [only] = await service.list('acme');
    expect(only).toEqual({
      kid: db.rows[0]!.kid,
      algorithm: 'RS256',
      createdAt: expect.any(String),
      current: true,
      status: 'current',
      activatesAt: null,
      retiresAt: null,
    });
    expect(Object.keys(only!)).not.toContain('privateKey');
    expect(Object.keys(only!)).not.toContain('publicKey');
  });

  it('a rotation adds the current key and keeps the previous one published', async () => {
    const first = db.rows[0]!.kid;
    const r = await service.rotate('acme');
    expect(r.current).not.toBe(first);
    expect(r.retired).toEqual([]);
    expect(r.keys.map((k) => [k.kid, k.current])).toEqual([
      [r.current, true],
      [first, false],
    ]);
    // The new private key is stored encrypted, like every signing key.
    const stored = db.rows.find((x) => x.kid === r.current)!;
    expect(stored.privateKey).not.toContain('PRIVATE KEY');
    expect(signingKeySecrets.privateKeyPem(crypto, stored)).toContain(
      '-----BEGIN PRIVATE KEY-----',
    );
  });

  it('an emergency rotation retires every other key in the same step', async () => {
    const first = db.rows[0]!.kid;
    await service.rotate('acme');
    const r = await service.rotate('acme', { retirePrevious: true });
    expect(r.retired).toHaveLength(2);
    expect(r.retired).toContain(first);
    expect(r.keys).toEqual([
      expect.objectContaining({ kid: r.current, current: true }),
    ]);
    expect(db.rows.map((x) => x.kid)).toEqual([r.current]);
    expect(db.prisma.$transaction).toHaveBeenCalled();
  });

  it('retires a previous key; refuses the current one, and an unknown one', async () => {
    const first = db.rows[0]!.kid;
    await expect(service.retire('acme', first)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const r = await service.rotate('acme');
    await expect(service.retire('acme', r.current)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const done = await service.retire('acme', first);
    expect(done.retired).toBe(first);
    expect(done.keys.map((k) => k.kid)).toEqual([r.current]);
    await expect(service.retire('acme', first)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('lists a key the schedule published ahead of time last, as next; previous keys with their retirement', async () => {
    const first = db.rows[0]!.kid;
    const r = await service.rotate('acme');
    // As the scheduler publishes one: not active, with its activation time.
    await db.prisma.realmSigningKey.create({
      data: {
        realmId: 'r1',
        ...signingKeySecrets.createData(crypto, await jwk.generateRsaKeyPair()),
        active: false,
        activatesAt: new Date('2030-01-01T00:00:00.000Z'),
      } as never,
    });
    const pending = db.rows[db.rows.length - 1]!.kid;
    const keys = await service.list('acme');
    expect(keys.map((k) => [k.kid, k.status, k.current])).toEqual([
      [r.current, 'current', true],
      [first, 'previous', false],
      [pending, 'next', false],
    ]);
    expect(keys[2]!.activatesAt).toBe('2030-01-01T00:00:00.000Z');
    // The previous key goes 31 days (the automatic retention) after the current one took over.
    const current = db.rows.find((x) => x.kid === r.current)!;
    expect(keys[1]!.retiresAt).toBe(
      new Date(current.createdAt.getTime() + 31 * 86_400_000).toISOString(),
    );
  });

  it('a manual rotation drops the key the schedule published ahead of time', async () => {
    await db.prisma.realmSigningKey.create({
      data: {
        realmId: 'r1',
        ...signingKeySecrets.createData(crypto, await jwk.generateRsaKeyPair()),
        active: false,
        activatesAt: new Date('2030-01-01T00:00:00.000Z'),
      } as never,
    });
    const pending = db.rows[1]!.kid;
    const r = await service.rotate('acme');
    expect(r.retired).toEqual([]);
    expect(db.rows.map((x) => x.kid)).not.toContain(pending);
    expect(r.keys.map((k) => k.status)).toEqual(['current', 'previous']);
  });

  it('shows the schedule', async () => {
    const s = await service.schedule('acme');
    expect(s).toMatchObject({
      rotationDays: 90,
      prePublishHours: 24,
      effectiveRetainDays: 31,
      nextPublishAt: expect.any(String),
      nextActivationAt: expect.any(String),
    });
    await expect(service.schedule('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  describe('ES256 and EdDSA keys', () => {
    it('rotating an algorithm the realm has no key of adds its first, current for that algorithm', async () => {
      const rsa = db.rows[0]!.kid;
      const ec = await service.rotate('acme', { algorithm: 'ES256' });
      const ed = await service.rotate('acme', { algorithm: 'EdDSA' });
      const keys = await service.list('acme');
      expect(keys.map((k) => [k.kid, k.algorithm, k.status]).sort()).toEqual(
        [
          [rsa, 'RS256', 'current'],
          [ec.current, 'ES256', 'current'],
          [ed.current, 'EdDSA', 'current'],
        ].sort(),
      );
      const stored = db.rows.find((r) => r.kid === ed.current)!;
      expect(stored.algorithm).toBe('EdDSA');
      expect(stored.privateKey).not.toContain('PRIVATE KEY');
    });

    it("rotating one algorithm leaves the others' keys alone, retirePrevious included", async () => {
      const rsa = db.rows[0]!.kid;
      const ec1 = await service.rotate('acme', { algorithm: 'ES256' });
      const ec2 = await service.rotate('acme', { algorithm: 'ES256' });
      let keys = await service.list('acme');
      expect(keys.find((k) => k.kid === ec1.current)!.status).toBe('previous');
      expect(keys.find((k) => k.kid === rsa)!.status).toBe('current');
      const ec3 = await service.rotate('acme', {
        algorithm: 'ES256',
        retirePrevious: true,
      });
      expect(ec3.retired.sort()).toEqual([ec1.current, ec2.current].sort());
      keys = await service.list('acme');
      expect(keys.map((k) => k.kid).sort()).toEqual([rsa, ec3.current].sort());
    });

    it('never retires the current RS256 key', async () => {
      await service.rotate('acme', { algorithm: 'ES256' });
      await expect(
        service.retire('acme', db.rows[0]!.kid),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("retires an algorithm's last key only when nothing signs with it", async () => {
      const ec = await service.rotate('acme', { algorithm: 'ES256' });
      db.clients.push({ clientId: 'app', idTokenSignedResponseAlg: 'ES256' });
      await expect(service.retire('acme', ec.current)).rejects.toThrow(
        /client app/,
      );
      db.clients.length = 0;
      const done = await service.retire('acme', ec.current);
      expect(done.keys.map((k) => k.algorithm)).toEqual(['RS256']);
    });

    it("refuses to retire an algorithm's current key while older keys of it remain", async () => {
      await service.rotate('acme', { algorithm: 'EdDSA' });
      const ed2 = await service.rotate('acme', { algorithm: 'EdDSA' });
      await expect(service.retire('acme', ed2.current)).rejects.toThrow(
        /other keys/,
      );
    });
  });

  it('a realm that does not exist is 404', async () => {
    await expect(service.list('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.rotate('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.retire('nope', 'k')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
