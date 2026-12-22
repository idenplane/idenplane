import { organizationRequiresMfa } from '../organizations/organization-mfa.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { loadEffectiveMemberships } from '../roles/effective-roles.js';

/** Read live policy for both first-factor sign-in and password-session reuse. */
export async function membershipRequiresMfa(
  prisma: PrismaService,
  realmId: string,
  userId: string,
): Promise<boolean> {
  if (await organizationRequiresMfa(prisma, realmId, userId)) return true;

  const { groupIds, roles } = await loadEffectiveMemberships(prisma, userId);
  if (groupIds.size) {
    const group = await prisma.group.findFirst({
      where: { realmId, requireMfa: true, id: { in: [...groupIds] } },
      select: { id: true },
    });
    if (group) return true;
  }

  const roleIds = roles
    .filter((role) => role.clientId === null)
    .map((role) => role.id);
  if (!roleIds.length) return false;
  const role = await prisma.role.findFirst({
    where: { realmId, clientId: null, requireMfa: true, id: { in: roleIds } },
    select: { id: true },
  });
  return !!role;
}
