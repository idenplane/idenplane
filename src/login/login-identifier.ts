import type { Prisma, PrismaClient, User } from '@prisma/client';
import { emailEquals } from '../users/user-email.js';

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
  return findUniqueUserByEmail(prisma, realmId, identifier);
}

async function findUniqueUserByEmail(
  prisma: UserReader,
  realmId: string,
  email: string,
): Promise<User | null> {
  const where: Prisma.UserWhereInput = {
    realmId,
    email: emailEquals(email.trim()),
  };
  const byEmail = await prisma.user.findMany({ where, take: 2 });
  return byEmail.length === 1 ? byEmail[0] : null;
}

/** Addressed mail keeps working for legacy accounts with an exact match. */
export async function findUserByEmail(
  prisma: UserReader,
  realmId: string,
  email: string,
): Promise<User | null> {
  const address = email.trim();
  const exact = await prisma.user.findUnique({
    where: { realmId_email: { realmId, email: address } },
  });
  return exact ?? findUniqueUserByEmail(prisma, realmId, address);
}
