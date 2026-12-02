import {
  buildSubject,
  SubjectAttributesService,
  type SubjectSource,
} from './subject-attributes.js';

const user = {
  id: 'u1',
  username: 'alice',
  email: 'alice@example.com',
  emailVerified: true,
  firstName: 'Alice',
  lastName: 'Liddell',
};

const source: SubjectSource = {
  user,
  realmRoles: ['editor', 'viewer', 'editor'],
  resourceAccess: { 'reports-api': { roles: ['export', 'export'] } },
  groups: [
    { name: 'backend', path: '/engineering/backend' },
    { name: 'oncall', path: '/oncall' },
  ],
  organizations: [{ slug: 'acme', role: 'admin' }],
  attributes: [
    { name: 'department', value: 'engineering' },
    { name: 'clearance', value: '3' },
  ],
};

describe('buildSubject', () => {
  it('builds the subject from the user, roles, groups, organizations and attributes', () => {
    expect(buildSubject(source)).toEqual({
      userId: 'u1',
      username: 'alice',
      email: 'alice@example.com',
      emailVerified: true,
      firstName: 'Alice',
      lastName: 'Liddell',
      roles: ['editor', 'viewer'],
      clientRoles: { 'reports-api': ['export'] },
      groups: ['backend', 'oncall'],
      groupPaths: ['/engineering/backend', '/oncall'],
      organizations: ['acme'],
      organizationRoles: { acme: 'admin' },
      attributes: { department: 'engineering', clearance: '3' },
    });
  });

  it('adds the token claims and its scopes when there is a token', () => {
    const subject = buildSubject({
      ...source,
      claims: { sub: 'u1', scope: 'openid profile', acr: '2' },
    });
    expect(subject.claims).toEqual({
      sub: 'u1',
      scope: 'openid profile',
      acr: '2',
    });
    expect(subject.scopes).toEqual(['openid', 'profile']);
  });

  it('has no claims without a token', () => {
    const subject = buildSubject(source);
    expect(subject).not.toHaveProperty('claims');
    expect(subject).not.toHaveProperty('scopes');
  });

  it('keeps an attribute named __proto__ an ordinary key', () => {
    const subject = buildSubject({
      ...source,
      attributes: [{ name: '__proto__', value: 'x' }],
    });
    expect(Object.getPrototypeOf(subject.attributes)).toBe(Object.prototype);
    expect(
      Object.prototype.hasOwnProperty.call(subject.attributes, '__proto__'),
    ).toBe(true);
  });
});

describe('SubjectAttributesService.forUser', () => {
  const profile = {
    ...user,
    realmId: 'realm-a',
    enabled: true,
    federationLink: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  function service(overrides: { profile?: unknown } = {}) {
    const prisma = {
      userGroup: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { group: { name: 'backend', parentId: 'g-eng' } },
          ]),
      },
      group: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ name: 'engineering', parentId: null }),
      },
      organizationMember: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { role: 'member', organization: { slug: 'acme' } },
          ]),
      },
      userAttribute: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { value: 'engineering', attribute: { name: 'department' } },
          ]),
      },
    };
    const lookups = {
      userProfile: jest
        .fn()
        .mockResolvedValue(
          'profile' in overrides ? overrides.profile : profile,
        ),
      userGrants: jest.fn().mockResolvedValue({
        attributeClaims: {},
        realmRoles: ['editor'],
        resourceAccess: {},
      }),
    };
    const svc = new SubjectAttributesService(
      prisma as any,
      lookups as any,
      {} as any,
    );
    return { svc, prisma, lookups };
  }

  it('loads the subject of a user of the realm, scoping every query to it', async () => {
    const { svc, prisma } = service();
    const subject = await svc.forUser('realm-a', 'u1', { scope: 'openid' });
    expect(subject).toMatchObject({
      userId: 'u1',
      roles: ['editor'],
      groups: ['backend'],
      groupPaths: ['/engineering/backend'],
      organizations: ['acme'],
      attributes: { department: 'engineering' },
      scopes: ['openid'],
    });
    expect(prisma.userGroup.findMany.mock.calls[0][0].where).toEqual({
      userId: 'u1',
      group: { realmId: 'realm-a' },
    });
    expect(prisma.organizationMember.findMany.mock.calls[0][0].where).toEqual({
      userId: 'u1',
      organization: { realmId: 'realm-a', enabled: true },
    });
    expect(prisma.userAttribute.findMany.mock.calls[0][0].where).toEqual({
      userId: 'u1',
      attribute: { realmId: 'realm-a' },
    });
  });

  it("reads nothing more for another realm's user", async () => {
    const { svc, prisma, lookups } = service();
    await expect(svc.forUser('realm-b', 'u1')).resolves.toBeNull();
    expect(lookups.userGrants).not.toHaveBeenCalled();
    expect(prisma.userAttribute.findMany).not.toHaveBeenCalled();
  });

  it('is null for a disabled or unknown user', async () => {
    await expect(
      service({ profile: { ...profile, enabled: false } }).svc.forUser(
        'realm-a',
        'u1',
      ),
    ).resolves.toBeNull();
    await expect(
      service({ profile: null }).svc.forUser('realm-a', 'u1'),
    ).resolves.toBeNull();
  });
});
