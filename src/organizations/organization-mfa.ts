import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Whether an organization requires the user to sign in with a second
 * factor: the user is a member of an enabled organization of the realm
 * that has `requireMfa` on.
 *
 * It holds for every sign-in of the user in the realm, whichever client
 * or organization the sign-in is for: the SSO session it creates serves
 * every client, so a per-request rule would let a single-factor session
 * made for one client be reused for one that asks for the organization.
 */
export async function organizationRequiresMfa(
  prisma: Pick<PrismaService, 'organizationMember'>,
  realmId: string,
  userId: string,
): Promise<boolean> {
  const count = await prisma.organizationMember.count({
    where: {
      userId,
      organization: { realmId, enabled: true, requireMfa: true },
    },
  });
  return count > 0;
}
