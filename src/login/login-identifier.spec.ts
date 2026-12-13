import { findUserByEmail, findUserByLoginName } from './login-identifier.js';

describe('findUserByLoginName', () => {
  const alice = { id: 'u-1', username: 'alice', email: 'Alice@Example.com' };
  let prisma: { user: { findUnique: jest.Mock; findMany: jest.Mock } };

  beforeEach(() => {
    prisma = { user: { findUnique: jest.fn(), findMany: jest.fn() } };
  });

  it('finds the account by username, as before', async () => {
    prisma.user.findUnique.mockResolvedValue(alice);
    await expect(
      findUserByLoginName(prisma as never, 'r-1', 'alice'),
    ).resolves.toBe(alice);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('does not look up an address for a name without @', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      findUserByLoginName(prisma as never, 'r-1', 'bob'),
    ).resolves.toBeNull();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('finds the account by e-mail address, without case', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.findMany.mockResolvedValue([alice]);
    await expect(
      findUserByLoginName(prisma as never, 'r-1', ' alice@example.COM '),
    ).resolves.toBe(alice);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: {
        realmId: 'r-1',
        email: { equals: 'alice@example.COM', mode: 'insensitive' },
      },
      take: 2,
    });
  });

  it.each([findUserByLoginName, findUserByEmail])(
    '%p finds a literal underscore without matching other characters',
    async (lookup) => {
      const literal = { ...alice, email: 'a_b@example.test' };
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.findMany.mockImplementation(async ({ where }) =>
        where.email.equals === 'A\\_B@example.test' ? [literal] : [],
      );
      await expect(
        lookup(prisma as never, 'r-1', 'A_B@example.test'),
      ).resolves.toBe(literal);
      await expect(
        lookup(prisma as never, 'r-1', 'AXB@example.test'),
      ).resolves.toBeNull();
    },
  );

  it('names nobody when two accounts have the address in different case', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.findMany.mockResolvedValue([alice, { ...alice, id: 'u-2' }]);
    await expect(
      findUserByLoginName(prisma as never, 'r-1', 'alice@example.com'),
    ).resolves.toBeNull();
  });

  it('prefers an account whose username is the address over another one whose e-mail it is', async () => {
    const named = { id: 'u-3', username: 'alice@example.com', email: null };
    prisma.user.findUnique.mockResolvedValue(named);
    await expect(
      findUserByLoginName(prisma as never, 'r-1', 'alice@example.com'),
    ).resolves.toBe(named);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});
