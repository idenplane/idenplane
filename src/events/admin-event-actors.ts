import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';

const API_KEY_PREFIX = 'api-key:';
const ADMIN_API_KEY_ACTOR = 'api-key:admin';

/** Names are read against the current accounts and keys, once for the page. */
export async function resolveAdminActorNames(
  prisma: PrismaService,
  events: ReadonlyArray<{ adminUserId: string }>,
): Promise<Map<string, string>> {
  const names = new Map([[ADMIN_API_KEY_ACTOR, 'ADMIN_API_KEY']]);
  const userIds: string[] = [];
  const keyIds: string[] = [];
  for (const id of new Set(events.map((event) => event.adminUserId))) {
    if (id === ADMIN_API_KEY_ACTOR) continue;
    if (id.startsWith(API_KEY_PREFIX))
      keyIds.push(id.slice(API_KEY_PREFIX.length));
    else userIds.push(id);
  }

  const queries: Prisma.Sql[] = [];
  if (userIds.length) {
    queries.push(Prisma.sql`
      SELECT "id" AS "actorId", "username" AS "name"
      FROM "users" WHERE "id" IN (${Prisma.join(userIds)})
    `);
  }
  if (keyIds.length) {
    queries.push(Prisma.sql`
      SELECT ${API_KEY_PREFIX} || "id" AS "actorId", "name"
      FROM "admin_api_keys" WHERE "id" IN (${Prisma.join(keyIds)})
    `);
  }
  if (queries.length) {
    const actors = await prisma.$queryRaw<
      Array<{ actorId: string; name: string }>
    >(Prisma.join(queries, ' UNION ALL '));
    for (const actor of actors) names.set(actor.actorId, actor.name);
  }
  return names;
}
