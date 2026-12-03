import type { Realm, User } from '@prisma/client';
import { AccountLauncherService } from './account-launcher.service.js';

describe('AccountLauncherService', () => {
  const realm = { id: 'realm-1', name: 'acme' } as Realm;
  const user = { id: 'user-1', realmId: 'realm-1' } as User;

  let prisma: {
    proxyApplication: { findMany: jest.Mock };
    client: { findMany: jest.Mock };
    userGroup: { findMany: jest.Mock };
    group: { findUnique: jest.Mock };
  };
  let lookups: { userGrants: jest.Mock };
  let decisions: { decideForUser: jest.Mock };
  let service: AccountLauncherService;

  const proxy = (overrides: Record<string, unknown> = {}) => ({
    name: 'Grafana',
    allowedRedirectUris: ['https://grafana.example.com/*'],
    allowedRoles: [],
    allowedGroups: [],
    client: {
      clientId: 'grafana-proxy',
      description: 'Dashboards',
      policyEnforcementMode: 'DISABLED',
    },
    ...overrides,
  });
  const client = (overrides: Record<string, unknown> = {}) => ({
    clientId: 'billing',
    name: 'Billing',
    description: null,
    baseUrl: 'https://billing.example.com/',
    policyEnforcementMode: 'DISABLED',
    ...overrides,
  });

  beforeEach(() => {
    prisma = {
      proxyApplication: { findMany: jest.fn().mockResolvedValue([]) },
      client: { findMany: jest.fn().mockResolvedValue([]) },
      userGroup: { findMany: jest.fn().mockResolvedValue([]) },
      group: { findUnique: jest.fn() },
    };
    lookups = {
      userGrants: jest
        .fn()
        .mockResolvedValue({ realmRoles: ['staff'], resourceAccess: {} }),
    };
    decisions = { decideForUser: jest.fn() };
    service = new AccountLauncherService(
      prisma as never,
      lookups as never,
      {} as never,
      decisions as never,
    );
  });

  it('lists proxy applications and clients with a home URL, by name', async () => {
    prisma.proxyApplication.findMany.mockResolvedValue([proxy()]);
    prisma.client.findMany.mockResolvedValue([
      client(),
      client({
        clientId: 'admin-tool',
        name: null,
        baseUrl: 'https://admin.example.com',
      }),
    ]);
    const apps = await service.listApplications(realm, user);
    expect(apps).toEqual([
      {
        name: 'admin-tool',
        description: null,
        url: 'https://admin.example.com',
        kind: 'client',
      },
      {
        name: 'Billing',
        description: null,
        url: 'https://billing.example.com/',
        kind: 'client',
      },
      {
        name: 'Grafana',
        description: 'Dashboards',
        url: 'https://grafana.example.com/',
        kind: 'proxy',
      },
    ]);
    // Enabled ones of this realm; a proxy's client only as the application.
    expect(prisma.proxyApplication.findMany.mock.calls[0][0].where).toEqual({
      realmId: 'realm-1',
      enabled: true,
      client: { enabled: true },
    });
    expect(prisma.client.findMany.mock.calls[0][0].where).toEqual({
      realmId: 'realm-1',
      enabled: true,
      baseUrl: { not: null },
      proxyApplications: { none: {} },
    });
  });

  it("applies a proxy application's allowed roles and groups", async () => {
    prisma.proxyApplication.findMany.mockResolvedValue([
      proxy({ name: 'Staff only', allowedRoles: ['staff'] }),
      proxy({ name: 'Admins only', allowedRoles: ['admin'] }),
      proxy({ name: 'Backend team', allowedGroups: ['/engineering/backend'] }),
    ]);
    prisma.userGroup.findMany.mockResolvedValue([
      { group: { name: 'frontend', parentId: 'g-eng' } },
    ]);
    prisma.group.findUnique.mockResolvedValue({
      name: 'engineering',
      parentId: null,
    });
    const apps = await service.listApplications(realm, user);
    expect(apps.map((a) => a.name)).toEqual(['Staff only']);
  });

  it('leaves out a proxy application without a usable return URL', async () => {
    prisma.proxyApplication.findMany.mockResolvedValue([
      proxy({ allowedRedirectUris: ['not a url'] }),
    ]);
    expect(await service.listApplications(realm, user)).toEqual([]);
  });

  it("follows a client's authorization policies, without recording anything", async () => {
    prisma.client.findMany.mockResolvedValue([
      client({
        clientId: 'permitted',
        name: 'Permitted',
        policyEnforcementMode: 'ENFORCING',
      }),
      client({
        clientId: 'no-policy',
        name: 'No policy',
        policyEnforcementMode: 'ENFORCING',
      }),
      client({
        clientId: 'lenient',
        name: 'Lenient',
        policyEnforcementMode: 'PERMISSIVE',
      }),
      client({
        clientId: 'denied',
        name: 'Denied',
        policyEnforcementMode: 'PERMISSIVE',
      }),
    ]);
    const answers: Record<string, string> = {
      permitted: 'PERMIT',
      'no-policy': 'NOT_APPLICABLE',
      lenient: 'NOT_APPLICABLE',
      denied: 'DENY',
    };
    decisions.decideForUser.mockImplementation(
      (_realm, _user, _questions, options: { clientId: string }) =>
        Promise.resolve({
          results: [{ decision: answers[options.clientId], policies: [] }],
        }),
    );
    const apps = await service.listApplications(realm, user);
    expect(apps.map((a) => a.name)).toEqual(['Lenient', 'Permitted']);
    expect(decisions.decideForUser).toHaveBeenCalledWith(
      realm,
      'user-1',
      [{ action: 'token', resource: { type: 'client', id: 'permitted' } }],
      { clientId: 'permitted' },
    );
  });

  it('never links to a home URL that is not http(s)', async () => {
    prisma.client.findMany.mockResolvedValue([
      client({ baseUrl: 'javascript:alert(1)' }),
    ]);
    expect(await service.listApplications(realm, user)).toEqual([]);
  });
});
