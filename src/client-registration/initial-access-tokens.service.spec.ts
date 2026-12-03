import { NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Realm } from '@prisma/client';
import { InitialAccessTokensService } from './initial-access-tokens.service.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const realm = { id: 'realm-1', name: 'acme' } as Realm;

describe('InitialAccessTokensService', () => {
  let prisma: {
    clientInitialAccessToken: Record<string, jest.Mock>;
    $executeRaw: jest.Mock;
  };
  let service: InitialAccessTokensService;

  beforeEach(() => {
    prisma = {
      clientInitialAccessToken: {
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => ({
            id: 'iat-1',
            uses: 0,
            ...data,
          }),
        ),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        deleteMany: jest.fn(),
      },
      $executeRaw: jest.fn(),
    };
    service = new InitialAccessTokensService(
      prisma as never,
      { generateSecret: () => 'the-token', sha256 } as never,
    );
  });

  it('creates a token, stores only its hash and shows it once', async () => {
    const res = await service.create(
      realm,
      { expiration: 3600, count: 5 },
      'admin-1',
    );
    const data = prisma.clientInitialAccessToken.create.mock.calls[0][0].data;
    expect(data.tokenHash).toBe(sha256('the-token'));
    expect(JSON.stringify(data)).not.toContain('"the-token"');
    expect(data.maxUses).toBe(5);
    expect(data.createdBy).toBe('admin-1');
    expect(data.expiresAt.getTime() - data.createdAt.getTime()).toBe(3_600_000);
    expect(res).toMatchObject({
      id: 'iat-1',
      token: 'the-token',
      count: 5,
      remainingCount: 5,
      expiration: 3600,
      expired: false,
    });
  });

  it('defaults to one registration within a day', async () => {
    const res = await service.create(realm, {}, null);
    expect(res.count).toBe(1);
    expect(res.expiration).toBe(86_400);
  });

  it('lists the realm’s tokens without the tokens', async () => {
    const now = Date.now();
    prisma.clientInitialAccessToken.findMany.mockResolvedValue([
      {
        id: 'a',
        realmId: realm.id,
        tokenHash: 'h',
        createdAt: new Date(now - 10_000),
        expiresAt: new Date(now - 1_000),
        maxUses: 2,
        uses: 3,
        createdBy: null,
      },
    ]);
    const [view] = await service.list(realm);
    expect(view).toMatchObject({ id: 'a', expired: true, remainingCount: 0 });
    expect(view).not.toHaveProperty('token');
    expect(view).not.toHaveProperty('tokenHash');
  });

  it('revokes a token of the realm, 404 for another', async () => {
    prisma.clientInitialAccessToken.deleteMany.mockResolvedValueOnce({
      count: 1,
    });
    await service.remove(realm, 'a');
    expect(prisma.clientInitialAccessToken.deleteMany).toHaveBeenCalledWith({
      where: { id: 'a', realmId: realm.id },
    });
    prisma.clientInitialAccessToken.deleteMany.mockResolvedValueOnce({
      count: 0,
    });
    await expect(service.remove(realm, 'b')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  describe('check', () => {
    const row = (over: Record<string, unknown> = {}) => ({
      id: 'iat-1',
      realmId: realm.id,
      expiresAt: new Date(Date.now() + 60_000),
      uses: 0,
      maxUses: 1,
      ...over,
    });

    it('finds an unexpired token with uses left by its hash', async () => {
      prisma.clientInitialAccessToken.findUnique.mockResolvedValue(row());
      expect(await service.check(realm, 'tok')).toBe('iat-1');
      expect(prisma.clientInitialAccessToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: sha256('tok') },
      });
    });

    it.each([
      ['unknown', null],
      ['of another realm', row({ realmId: 'other' })],
      ['expired', row({ expiresAt: new Date(Date.now() - 1) })],
      ['used up', row({ uses: 1 })],
    ])('refuses a token that is %s', async (_label, found) => {
      prisma.clientInitialAccessToken.findUnique.mockResolvedValue(found);
      expect(await service.check(realm, 'tok')).toBeNull();
    });
  });

  it('counts a use with one conditional update', async () => {
    prisma.$executeRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    expect(await service.consume('iat-1')).toBe(true);
    expect(await service.consume('iat-1')).toBe(false);
    const sql = (prisma.$executeRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain('"uses" < "max_uses"');
    expect(sql).toContain('"expires_at" > NOW()');
  });
});
