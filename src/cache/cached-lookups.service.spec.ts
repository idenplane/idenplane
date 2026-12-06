import { CachedLookupsService } from './cached-lookups.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { Logger } from '@nestjs/common';
import { SigningKeyUnavailableError } from '../auth/signing-key-unavailable.error.js';

const makeCache = () => {
  const rows = new Map<string, unknown>();
  return {
    rows,
    getLocalClientRow: jest.fn(
      (r: string, c: string) => rows.get(`c:${r}:${c}`) ?? null,
    ),
    setLocalClientRow: jest.fn((r: string, c: string, v: unknown) =>
      rows.set(`c:${r}:${c}`, v),
    ),
    getLocalSigningKey: jest.fn(
      (r: string, alg = 'RS256') => rows.get(`k:${r}:${alg}`) ?? null,
    ),
    setLocalSigningKey: jest.fn((r: string, v: unknown, alg = 'RS256') =>
      rows.set(`k:${r}:${alg}`, v),
    ),
    getLocalVerificationKeys: jest.fn(
      (r: string) => rows.get(`v:${r}`) ?? null,
    ),
    setLocalVerificationKeys: jest.fn((r: string, v: unknown) =>
      rows.set(`v:${r}`, v),
    ),
  };
};

describe('CachedLookupsService', () => {
  const client = { id: 'c1', realmId: 'r1', clientId: 'app', enabled: true };
  const key = { id: 'k1', realmId: 'r1', kid: 'kid-1', active: true };
  // Published keys, newest (current) first: kid-2 replaced kid-1 in a rotation.
  const published = [
    {
      kid: 'kid-2',
      algorithm: 'RS256',
      publicKey: 'PUB-2',
      createdAt: new Date(2),
    },
    {
      kid: 'kid-1',
      algorithm: 'RS256',
      publicKey: 'PUB-1',
      createdAt: new Date(1),
    },
  ];
  /** A JWT-shaped string whose protected header is `header`. */
  const tokenWith = (header: Record<string, unknown>) =>
    `${Buffer.from(JSON.stringify(header)).toString('base64url')}.e30.sig`;
  let prisma: {
    client: { findUnique: jest.Mock };
    realmSigningKey: { findFirst: jest.Mock; findMany: jest.Mock };
  };
  let cache: ReturnType<typeof makeCache>;
  let lookups: CachedLookupsService;

  beforeEach(() => {
    prisma = {
      client: { findUnique: jest.fn().mockResolvedValue(client) },
      realmSigningKey: {
        findFirst: jest.fn().mockResolvedValue(key),
        findMany: jest.fn().mockResolvedValue(published),
      },
    };
    cache = makeCache();
    lookups = new CachedLookupsService(
      prisma as any,
      cache as any,
      new CryptoService(),
    );
  });

  it('reads a client from the database once, then from the cache', async () => {
    expect(await lookups.client('r1', 'app')).toEqual(client);
    expect(await lookups.client('r1', 'app')).toEqual(client);
    expect(prisma.client.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.client.findUnique).toHaveBeenCalledWith({
      where: { realmId_clientId: { realmId: 'r1', clientId: 'app' } },
    });
  });

  it('does not cache a client that does not exist', async () => {
    prisma.client.findUnique.mockResolvedValue(null);
    expect(await lookups.client('r1', 'nope')).toBeNull();
    expect(cache.setLocalClientRow).not.toHaveBeenCalled();
  });

  it('reads the newest active signing key once, then from the cache', async () => {
    expect(await lookups.activeSigningKey('r1')).toEqual(key);
    expect(await lookups.activeSigningKey('r1')).toEqual(key);
    expect(prisma.realmSigningKey.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.realmSigningKey.findFirst).toHaveBeenCalledWith({
      where: { realmId: 'r1', active: true, algorithm: 'RS256' },
      orderBy: { createdAt: 'desc' },
    });
  });

  describe('signing algorithms', () => {
    const keys: Record<string, { kid: string; algorithm: string }> = {
      RS256: { kid: 'rsa-1', algorithm: 'RS256' },
      ES256: { kid: 'ec-1', algorithm: 'ES256' },
    };
    beforeEach(() => {
      prisma.realmSigningKey.findFirst.mockImplementation(
        async ({ where }: { where: { algorithm: string } }) =>
          keys[where.algorithm] ? { ...key, ...keys[where.algorithm] } : null,
      );
    });

    it('keeps one current key per algorithm, each cached on its own', async () => {
      expect((await lookups.activeSigningKey('r1', 'ES256'))?.kid).toBe('ec-1');
      expect((await lookups.activeSigningKey('r1'))?.kid).toBe('rsa-1');
      expect((await lookups.activeSigningKey('r1', 'ES256'))?.kid).toBe('ec-1');
      expect(prisma.realmSigningKey.findFirst).toHaveBeenCalledTimes(2);
      expect(await lookups.activeSigningKey('r1', 'EdDSA')).toBeNull();
    });

    it("signs with the client's choice, else the realm default, else RS256", async () => {
      const realm = { id: 'r1', name: 'acme', defaultSigningAlg: 'ES256' };
      expect((await lookups.tokenSigningKey(realm, null))?.kid).toBe('ec-1');
      expect((await lookups.tokenSigningKey(realm, 'RS256'))?.kid).toBe(
        'rsa-1',
      );
      expect(
        (
          await lookups.tokenSigningKey({
            id: 'r1',
            defaultSigningAlg: 'RS256',
          })
        )?.kid,
      ).toBe('rsa-1');
    });

    it('fails closed when the chosen algorithm has no key: never RS256 instead', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      try {
        const realm = { id: 'r1', name: 'acme', defaultSigningAlg: 'RS256' };
        const refused = lookups.tokenSigningKey(realm, 'EdDSA', 'fapi-app');
        await expect(refused).rejects.toBeInstanceOf(
          SigningKeyUnavailableError,
        );
        const err = (await refused.catch(
          (e: unknown) => e,
        )) as SigningKeyUnavailableError;
        expect(err.code).toBe('server_error');
        expect(err.httpStatus).toBe(500);
        expect(error).toHaveBeenCalledWith(
          expect.stringMatching(/realm acme, client fapi-app, algorithm EdDSA/),
        );
        // The realm default too.
        await expect(
          lookups.tokenSigningKey({ id: 'r1', defaultSigningAlg: 'EdDSA' }),
        ).rejects.toBeInstanceOf(SigningKeyUnavailableError);
        expect(prisma.realmSigningKey.findFirst).not.toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ algorithm: 'RS256' }),
          }),
        );
      } finally {
        error.mockRestore();
      }
    });

    it('lists the algorithms of the active keys, RS256 first', async () => {
      prisma.realmSigningKey.findMany.mockResolvedValue([
        { ...published[0], algorithm: 'EdDSA', active: true },
        { ...published[1], algorithm: 'RS256', active: true },
        { kid: 'next', algorithm: 'ES256', active: false },
      ]);
      expect(await lookups.signingAlgorithms('r1')).toEqual(['RS256', 'EdDSA']);
    });
  });

  it('hands out the private key decrypted, read once', async () => {
    const crypto = new CryptoService();
    prisma.realmSigningKey.findFirst.mockResolvedValue({
      ...key,
      privateKey: crypto.encryptSecret('-----BEGIN PRIVATE KEY-----x'),
    });
    const got = await lookups.activeSigningKey('r1');
    expect(got?.privateKey).toBe('-----BEGIN PRIVATE KEY-----x');
    expect(cache.setLocalSigningKey).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ privateKey: '-----BEGIN PRIVATE KEY-----x' }),
      'RS256',
    );
  });

  it('reads a legacy plaintext private key as is', async () => {
    prisma.realmSigningKey.findFirst.mockResolvedValue({
      ...key,
      privateKey: '-----BEGIN PRIVATE KEY-----legacy',
    });
    const got = await lookups.activeSigningKey('r1');
    expect(got?.privateKey).toBe('-----BEGIN PRIVATE KEY-----legacy');
  });

  it('does not cache a realm without a signing key', async () => {
    prisma.realmSigningKey.findFirst.mockResolvedValue(null);
    expect(await lookups.activeSigningKey('r1')).toBeNull();
    expect(cache.setLocalSigningKey).not.toHaveBeenCalled();
  });

  describe('verification keys (rotation)', () => {
    it('reads the published keys once, newest first, public halves only', async () => {
      expect(await lookups.verificationKeys('r1')).toEqual(published);
      expect(await lookups.verificationKeys('r1')).toEqual(published);
      expect(prisma.realmSigningKey.findMany).toHaveBeenCalledTimes(1);
      // The active keys first, then the one the rotation schedule published
      // ahead of time (a process that activated it may sign with it already).
      expect(prisma.realmSigningKey.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'r1',
          OR: [{ active: true }, { activatesAt: { not: null } }],
        },
        orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
        select: {
          kid: true,
          algorithm: true,
          publicKey: true,
          createdAt: true,
          active: true,
        },
      });
    });

    it('verifies a token with the published key its kid names, the previous one included', async () => {
      expect(
        (
          await lookups.verificationKey(
            'r1',
            tokenWith({ alg: 'RS256', kid: 'kid-2' }),
          )
        )?.publicKey,
      ).toBe('PUB-2');
      expect(
        (
          await lookups.verificationKey(
            'r1',
            tokenWith({ alg: 'RS256', kid: 'kid-1' }),
          )
        )?.publicKey,
      ).toBe('PUB-1');
    });

    it('has no key for a retired or unknown kid, or for something that is not a JWT', async () => {
      expect(
        await lookups.verificationKey(
          'r1',
          tokenWith({ alg: 'RS256', kid: 'kid-0-retired' }),
        ),
      ).toBeNull();
      expect(await lookups.verificationKey('r1', 'not-a-jwt')).toBeNull();
      expect(await lookups.verificationKey('r1', '')).toBeNull();
    });

    it('gives a token without a kid the current key, as before rotation', async () => {
      expect(
        (await lookups.verificationKey('r1', tokenWith({ alg: 'RS256' })))?.kid,
      ).toBe('kid-2');
      prisma.realmSigningKey.findMany.mockResolvedValue([]);
      cache.rows.clear();
      expect(
        await lookups.verificationKey('r1', tokenWith({ alg: 'RS256' })),
      ).toBeNull();
    });
  });
});
