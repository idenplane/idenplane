import type { PrismaService } from '../prisma/prisma.service.js';

/** Explicit revocation closes any rotation windows in the token's session. */
export async function revokeRefreshToken(
  prisma: PrismaService,
  token: { id: string; sessionId: string },
): Promise<void> {
  await prisma.$transaction([
    prisma.refreshToken.updateMany({
      where: { sessionId: token.sessionId, rotatedAt: { not: null } },
      data: { rotatedAt: null },
    }),
    prisma.refreshToken.update({
      where: { id: token.id },
      data: { revoked: true, rotatedAt: null },
    }),
  ]);
}
