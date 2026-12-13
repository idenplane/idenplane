import { emailEquals, writeWithUniqueEmail } from './user-email.js';

describe('case-insensitive email writes', () => {
  it('compares address characters literally even when ILIKE treats them as wildcards', () => {
    expect(emailEquals('a_%@example.com')).toEqual({
      equals: 'a\\_\\%@example.com',
      mode: 'insensitive',
    });
  });

  it('rechecks the address under the database lock before writing', async () => {
    const db = {
      $executeRaw: jest.fn(),
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'other' }) },
    };
    const prisma = {
      $transaction: (run: (tx: typeof db) => unknown) => run(db),
    };
    const write = jest.fn();
    await expect(
      writeWithUniqueEmail(
        prisma as never,
        'acme',
        'Bob@example.com',
        () => new Error('existing address'),
        write,
        'self',
      ),
    ).rejects.toThrow('existing address');
    expect(db.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      db.user.findFirst.mock.invocationCallOrder[0],
    );
    expect(db.user.findFirst).toHaveBeenCalledWith({
      where: {
        realmId: 'acme',
        email: emailEquals('Bob@example.com'),
        id: { not: 'self' },
      },
      select: { id: true },
    });
    expect(write).not.toHaveBeenCalled();
  });
});
