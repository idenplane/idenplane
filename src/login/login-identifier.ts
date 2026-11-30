import type { Prisma, PrismaClient, User } from '@prisma/client';

type UserReader = {
  user: Pick<PrismaClient['user'], 'findUnique' | 'findMany'>;
};

/**
 * The user a sign-in names: the account with that username, as before;
 * otherwise, for an identifier with an `@`, the account with that e-mail
 * address (compared without case), but only when exactly one account of the
 * realm has it. A username always wins over another account's address.
 */
export async function findUserByLoginName(
  prisma: UserReader,
  realmId: string,
  identifier: string,
): Promise<User | null> {
  const byUsername = await prisma.user.findUnique({
    where: { realmId_username: { realmId, username: identifier } },
  });
  if (byUsername || !identifier.includes('@')) return byUsername;
  const where: Prisma.UserWhereInput = {
    realmId,
    email: { equals: identifier.trim(), mode: 'insensitive' },
  };
  const byEmail = await prisma.user.findMany({ where, take: 2 });
  return byEmail.length === 1 ? byEmail[0] : null;
}
