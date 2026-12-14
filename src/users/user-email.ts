import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';

/** Prisma uses ILIKE for insensitive equality, so escape SQL wildcards. */
export function emailEquals(email: string): Prisma.StringNullableFilter {
  return { equals: email.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' };
}

/** Check and write under the same realm/address lock, without changing storage. */
export async function writeWithUniqueEmail<T>(
  prisma: PrismaService,
  realmId: string,
  email: string | null | undefined,
  conflict: () => Error,
  write: (db: Prisma.TransactionClient) => Promise<T>,
  userId?: string,
): Promise<T> {
  if (!email) return write(prisma);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'user-email:' || ${realmId} || ':' || lower(${email}), 0
      ))
    `;
      const taken = await tx.user.findFirst({
        where: {
          realmId,
          email: emailEquals(email),
          ...(userId ? { id: { not: userId } } : {}),
        },
        select: { id: true },
      });
      if (taken) throw conflict();
      return write(tx);
    },
    { isolationLevel: 'ReadCommitted' },
  );
}
