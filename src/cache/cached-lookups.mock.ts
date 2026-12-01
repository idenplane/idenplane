/**
 * A CachedLookupsService for unit tests that asks the given Prisma mock
 * directly, the way the service does on a cache miss, so a spec's
 * `prisma.client.findUnique` / `prisma.realmSigningKey.findFirst` mocks keep
 * driving the code under test.
 */
export const lookupsBackedBy = (prisma: {
  client: { findUnique: (...args: unknown[]) => unknown };
  realmSigningKey: { findFirst: (...args: unknown[]) => unknown };
  user?: { findUnique: (...args: unknown[]) => unknown };
  session?: { findUnique: (...args: unknown[]) => unknown };
}) => ({
  client: (realmId: string, clientId: string) =>
    prisma.client.findUnique({
      where: { realmId_clientId: { realmId, clientId } },
    }),
  activeSigningKey: (realmId: string) =>
    prisma.realmSigningKey.findFirst({
      where: { realmId, active: true },
      orderBy: { createdAt: 'desc' },
    }),
  // The spec's one mocked key verifies whatever kid a token names; choosing
  // by kid is CachedLookupsService's own, tested in its spec.
  verificationKey: (realmId: string, _token: string) =>
    prisma.realmSigningKey.findFirst({
      where: { realmId, active: true },
      orderBy: { createdAt: 'desc' },
    }),
  verificationKeys: async (realmId: string) => {
    const key = await prisma.realmSigningKey.findFirst({
      where: { realmId, active: true },
      orderBy: { createdAt: 'desc' },
    });
    return key ? [key] : [];
  },
  userProfile: (userId: string) =>
    prisma.user?.findUnique({ where: { id: userId } }) ?? null,
  sessionExists: async (sessionId: string) =>
    ((await prisma.session?.findUnique({ where: { id: sessionId } })) ??
      null) !== null,
  userGrants: (_userId: string, load: () => Promise<unknown>) => load(),
  scopeMappers: (
    _realmId: string,
    _scopes: string[],
    load: () => Promise<unknown>,
  ) => load(),
  clientScopes: (_clientDbId: string, load: () => Promise<unknown>) => load(),
  realmScopeNames: (_realmId: string, load: () => Promise<unknown>) => load(),
});
