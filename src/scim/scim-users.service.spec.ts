import { ScimFilterParserService } from './filter-parser.service';
import { getPatchOperations } from './patch-request';
import { ScimException } from './scim-errors';
import { LdapOperationError } from '../user-federation/ldap.client';
import { ScimUsersService } from './scim-users.service';
import { SCIM_SCOPES } from './scim-access';
import { PasswordPolicyService } from '../password-policy/password-policy.service';
import type { BreachedPasswordService } from '../password-policy/breached-password.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { EventsService } from '../events/events.service';
import type { SessionsService } from '../sessions/sessions.service';
import type { CryptoService } from '../crypto/crypto.service';
import type { PasswordVerificationService } from '../crypto/password-verification.service';
import type { BruteForceService } from '../brute-force/brute-force.service';

const realm = {
  id: 'realm-1',
  name: 'acme',
  scimUserAutocreate: true,
  scimGroupSyncEnabled: true,
  scopes: SCIM_SCOPES,
};
const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

/** The realm row, with its password policy. */
const realmRow = (overrides: Record<string, unknown> = {}) => ({
  id: realm.id,
  name: realm.name,
  passwordMinLength: 8,
  passwordRequireUppercase: false,
  passwordRequireLowercase: false,
  passwordRequireDigits: true,
  passwordRequireSpecialChars: false,
  passwordHistoryCount: 3,
  ...overrides,
});

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    realmId: realm.id,
    username: 'jdoe',
    email: 'jdoe@example.com',
    firstName: 'Jane',
    lastName: 'Doe',
    enabled: true,
    federationLink: null,
    passwordHash: 'hashed:Current-passw0rd',
    scimExternalId: null,
    scimProfile: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    userGroups: [],
    ...overrides,
  };
}

/** A fake hash: `hashed:<password>`, checked by the fake verifier. */
const hash = (password: string) => `hashed:${password}`;

function setup(
  user: Record<string, unknown> = makeUser(),
  realmOverrides: Record<string, unknown> = {},
  ldapWrite?: unknown,
  mapped: {
    mappings?: Array<Record<string, unknown>>;
    attributes?: Array<Record<string, unknown>>;
    /** The user's stored custom attribute values. */
    values?: Array<{ attributeId: string; value: string }>;
  } = {},
) {
  let stored: Record<string, unknown> = { ...user };
  const history: Array<{ passwordHash: string }> = [];
  const prisma = {
    user: {
      findFirst: jest.fn(
        ({ where }: { where: Record<string, unknown> }): Promise<unknown> =>
          Promise.resolve(where['id'] === stored['id'] ? stored : null),
      ),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        stored = { ...stored, ...data };
        return Promise.resolve(stored);
      }),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(makeUser({ id: 'user-2', ...data })),
      ),
    },
    realm: {
      findUnique: jest.fn(() => Promise.resolve(realmRow(realmOverrides))),
    },
    scimAttributeMapping: {
      findMany: jest.fn(() =>
        Promise.resolve(
          (mapped.mappings ?? []).map((m, i) => ({
            id: `map-${i}`,
            resourceType: 'User',
            enabled: true,
            direction: 'inbound',
            ...m,
          })),
        ),
      ),
    },
    customAttribute: {
      findMany: jest.fn(() => Promise.resolve(mapped.attributes ?? [])),
    },
    userAttribute: {
      findMany: jest.fn(() => Promise.resolve(mapped.values ?? [])),
      upsert: jest.fn((args: unknown) => Promise.resolve(args)),
      deleteMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(
      async (
        ops: Array<Promise<unknown>> | ((db: unknown) => Promise<unknown>),
      ): Promise<unknown> =>
        typeof ops === 'function' ? ops(prisma) : Promise.all(ops),
    ),
    passwordHistory: {
      findMany: jest.fn(() => Promise.resolve([...history])),
      findFirst: jest.fn(() => Promise.resolve(history[0] ?? null)),
      createMany: jest.fn(
        ({ data }: { data: Array<{ passwordHash: string }> }) => {
          // Rows come oldest first; the newest ends up at the front.
          for (const row of data) {
            history.unshift({ passwordHash: row.passwordHash });
          }
          return Promise.resolve({ count: data.length });
        },
      ),
      deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
    },
  };
  const events = { recordAdminEvent: jest.fn().mockResolvedValue(undefined) };
  const sessions = {
    revokeAllUserSessions: jest.fn().mockResolvedValue(undefined),
  };
  const crypto = {
    hashPassword: jest.fn((password: string) =>
      Promise.resolve(hash(password)),
    ),
  };
  const passwords = {
    check: jest.fn(
      ({ passwordHash }: { passwordHash: string | null }, password: string) =>
        Promise.resolve({ valid: passwordHash === hash(password) }),
    ),
  };
  const bruteForce = { resetFailures: jest.fn().mockResolvedValue(undefined) };
  const breached = { breachCount: jest.fn().mockResolvedValue(0) };
  const policy = new PasswordPolicyService(
    prisma as unknown as PrismaService,
    passwords as unknown as PasswordVerificationService,
    breached as unknown as BreachedPasswordService,
  );
  const service = new ScimUsersService(
    prisma as unknown as PrismaService,
    events as unknown as EventsService,
    new ScimFilterParserService(),
    sessions as unknown as SessionsService,
    crypto as unknown as CryptoService,
    passwords as unknown as PasswordVerificationService,
    policy,
    bruteForce as unknown as BruteForceService,
    ldapWrite as never,
  );
  return {
    service,
    prisma,
    events,
    sessions,
    crypto,
    bruteForce,
    history,
    stored: () => stored,
  };
}

const ops = (operations: unknown[]) =>
  getPatchOperations({ Operations: operations });

async function scimErrorOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ScimException);
  return {
    status: (error as ScimException).getStatus(),
    scimType: (error as ScimException).scimType,
    detail: (error as ScimException).message,
  };
}

describe('ScimUsersService', () => {
  it.each([
    { ...realm, scopes: ['users:read', 'groups:write'] },
    { ...realm, scimGroupSyncEnabled: false },
  ])(
    'omits memberships even when explicitly projected without group access',
    async (access) => {
      const { service, prisma } = setup(
        makeUser({
          userGroups: [{ group: { id: 'g-1', name: 'HR' } }],
        }),
      );
      const user = await service.findById(access, 'user-1', ['groups.value']);
      expect(user).not.toHaveProperty('groups');
      expect(prisma.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ include: undefined }),
      );
      expect((await service.findById(realm, 'user-1')).groups).toMatchObject([
        { value: 'g-1', display: 'HR' },
      ]);
    },
  );

  describe('patch', () => {
    it('keeps an explicit deactivation when LDAP later enables the account', async () => {
      const { service, prisma } = setup({
        ...makeUser(),
        enabled: false,
        federationDisabled: true,
      });
      await service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', path: 'active', value: false }]),
      );
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { federationDisabled: null },
      });
    });

    it('disables the user and ends their sessions on deactivation', async () => {
      const { service, prisma, sessions } = setup();
      await service.patch(
        realm,
        'user-1',
        ops([{ op: 'Replace', path: 'active', value: 'False' }]),
      );
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { enabled: false },
      });
      expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
        realm,
        'user-1',
      );
      // The user is disabled before the sessions are ended, so no new
      // session can start in between.
      expect(prisma.user.update.mock.invocationCallOrder[0]).toBeLessThan(
        sessions.revokeAllUserSessions.mock.invocationCallOrder[0],
      );
    });

    it('does not end sessions for other changes or re-activation', async () => {
      const { service, sessions } = setup(makeUser({ enabled: false }));
      await service.patch(
        realm,
        'user-1',
        ops([
          { op: 'replace', path: 'active', value: true },
          { op: 'replace', path: 'name.givenName', value: 'J' },
        ]),
      );
      expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('stores profile attributes and returns them', async () => {
      const { service, prisma } = setup();
      const user = await service.patch(
        realm,
        'user-1',
        ops([
          { op: 'replace', path: 'displayName', value: 'Jane D' },
          { op: 'add', path: `${ENTERPRISE}:department`, value: 'Sales' },
          { op: 'add', path: 'externalId', value: 'obj-1' },
        ]),
      );
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          scimExternalId: 'obj-1',
          scimProfile: {
            displayName: 'Jane D',
            enterprise: { department: 'Sales' },
          },
        },
      });
      expect(user).toMatchObject({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', ENTERPRISE],
        externalId: 'obj-1',
        displayName: 'Jane D',
        [ENTERPRISE]: { department: 'Sales' },
      });
    });

    it('writes nothing when nothing changes', async () => {
      const { service, prisma } = setup();
      await service.patch(
        realm,
        'user-1',
        ops([
          { op: 'replace', path: 'name.givenName', value: 'Jane' },
          { op: 'replace', path: 'roles', value: [{ value: 'x' }] },
        ]),
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('refuses a userName taken by another user, in any case, with 409', async () => {
      const { service, prisma } = setup();
      prisma.user.findFirst.mockImplementation(
        ({ where }: { where: Record<string, unknown> }) => {
          if (where['id'] === 'user-1') return Promise.resolve(makeUser());
          const username = where['username'] as
            { equals: string; mode: string } | undefined;
          return Promise.resolve(
            username?.mode === 'insensitive' &&
              username.equals.toLowerCase() === 'taken'
              ? { id: 'user-9' }
              : null,
          );
        },
      );
      const error = await scimErrorOf(
        service.patch(
          realm,
          'user-1',
          ops([{ op: 'replace', path: 'userName', value: 'TAKEN' }]),
        ),
      );
      expect(error).toMatchObject({ status: 409, scimType: 'uniqueness' });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('drops passwords from the audit event', async () => {
      const { service, events } = setup();
      await service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', path: 'password', value: 'dummy-passw0rd' }]),
      );
      expect(JSON.stringify(events.recordAdminEvent.mock.calls)).not.toContain(
        'dummy-passw0rd',
      );
    });
  });

  describe('password', () => {
    it('sets a new password: hashed, dated, sessions ended, failures and history updated', async () => {
      const { service, prisma, sessions, bruteForce, history } = setup();
      const user = await service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', path: 'password', value: 'N3w-password' }]),
      );
      const data = prisma.user.update.mock.calls[0][0].data as Record<
        string,
        unknown
      >;
      expect(data['passwordHash']).toBe(hash('N3w-password'));
      expect(data['passwordChangedAt']).toBeInstanceOf(Date);
      expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
        realm,
        'user-1',
      );
      expect(bruteForce.resetFailures).toHaveBeenCalledWith(realm.id, 'user-1');
      // The replaced password joins the history too, so it stays refused.
      expect(history).toEqual([
        { passwordHash: hash('N3w-password') },
        { passwordHash: hash('Current-passw0rd') },
      ]);
      // Write-only: never in a response.
      expect(JSON.stringify(user)).not.toContain('N3w-password');
      expect(user).not.toHaveProperty('password');
    });

    it('accepts the no-path form Okta sends', async () => {
      const { service, prisma } = setup();
      await service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', value: { password: 'Okta-passw0rd' } }]),
      );
      expect(prisma.user.update.mock.calls[0][0].data).toMatchObject({
        passwordHash: hash('Okta-passw0rd'),
      });
    });

    it("refuses a password the realm's policy refuses, writing nothing", async () => {
      const { service, prisma, sessions } = setup();
      const error = await scimErrorOf(
        service.patch(
          realm,
          'user-1',
          ops([
            { op: 'replace', path: 'active', value: false },
            { op: 'replace', path: 'password', value: 'no-digits' },
          ]),
        ),
      );
      expect(error).toMatchObject({ status: 400, scimType: 'invalidValue' });
      expect(error.detail).toContain('digit');
      expect(error.detail).not.toContain('no-digits');
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('refuses a password from the history', async () => {
      const { service, history, prisma } = setup();
      history.push({ passwordHash: hash('0ld-password') });
      const error = await scimErrorOf(
        service.patch(
          realm,
          'user-1',
          ops([{ op: 'replace', path: 'password', value: '0ld-password' }]),
        ),
      );
      expect(error).toMatchObject({ status: 400, scimType: 'invalidValue' });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('treats the current password as no change (Okta re-sends it)', async () => {
      const { service, prisma, sessions, history } = setup();
      // Also in the history: re-sending it must not fail the history check.
      history.push({ passwordHash: hash('Current-passw0rd') });
      await service.update(realm, 'user-1', {
        schemas: [],
        userName: 'jdoe',
        name: { givenName: 'Jane', familyName: 'Doe' },
        emails: [{ value: 'jdoe@example.com', primary: true }],
        password: 'Current-passw0rd',
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('sets the password on create and records it', async () => {
      const { service, prisma, history } = setup();
      const created = await service.create(realm, {
        schemas: [],
        userName: 'new.user',
        password: 'Initial-passw0rd',
      });
      const data = prisma.user.create.mock.calls[0][0].data as Record<
        string,
        unknown
      >;
      expect(data['passwordHash']).toBe(hash('Initial-passw0rd'));
      expect(data['passwordChangedAt']).toBeInstanceOf(Date);
      expect(history).toEqual([{ passwordHash: hash('Initial-passw0rd') }]);
      expect(created).not.toHaveProperty('password');
    });

    it('refuses a weak password on create before creating the user', async () => {
      const { service, prisma } = setup();
      const error = await scimErrorOf(
        service.create(realm, {
          schemas: [],
          userName: 'new.user',
          password: 'short',
        }),
      );
      expect(error).toMatchObject({ status: 400, scimType: 'invalidValue' });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('keeps the password on a PUT that does not send one', async () => {
      const { service, prisma } = setup();
      await service.update(realm, 'user-1', {
        schemas: [],
        userName: 'jdoe',
        name: { givenName: 'Jane', familyName: 'Doe' },
        emails: [{ value: 'jdoe@example.com' }],
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('update (PUT)', () => {
    it('ends sessions when active turns false', async () => {
      const { service, sessions } = setup();
      await service.update(realm, 'user-1', {
        schemas: [],
        userName: 'jdoe',
        active: 'False' as unknown as boolean,
      });
      expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
        realm,
        'user-1',
      );
    });

    it('replaces: attributes left out are cleared, active is kept', async () => {
      const { service, prisma } = setup(
        makeUser({ scimProfile: { title: 'Engineer' }, scimExternalId: 'x' }),
      );
      await service.update(realm, 'user-1', { schemas: [], userName: 'jdoe' });
      expect(prisma.user.update.mock.calls[0][0].data).toMatchObject({
        email: null,
        firstName: null,
        lastName: null,
        scimExternalId: null,
      });
      expect(prisma.user.update.mock.calls[0][0].data).not.toHaveProperty(
        'enabled',
      );
    });

    it('stores externalId in its own column, never in federationLink', async () => {
      const { service, prisma } = setup();
      await service.update(realm, 'user-1', {
        schemas: [],
        userName: 'jdoe',
        externalId: 'ext-1',
      });
      const data = prisma.user.update.mock.calls[0][0].data as Record<
        string,
        unknown
      >;
      expect(data).not.toHaveProperty('federationLink');
      expect(data['scimExternalId']).toBe('ext-1');
    });
  });

  describe('delete', () => {
    it('disables the user and ends their sessions', async () => {
      const { service, prisma, sessions } = setup();
      await service.delete(realm, 'user-1');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { enabled: false, federationDisabled: null },
      });
      expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
        realm,
        'user-1',
      );
    });
  });

  describe('create', () => {
    it('honours active=false and needs a userName', async () => {
      const { service, prisma } = setup();
      await service.create(realm, {
        schemas: [],
        userName: 'new.user',
        active: 'False' as unknown as boolean,
      });
      expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
        username: 'new.user',
        enabled: false,
      });
      await expect(
        service.create(realm, { schemas: [] } as never),
      ).rejects.toMatchObject({ scimType: 'invalidValue' });
    });

    it('returns 2.0 schemas, a work email and an absolute location', async () => {
      const { service } = setup();
      const created = await service.create(realm, {
        schemas: [],
        userName: 'new.user',
        emails: [{ value: 'new.user@example.com' }],
      });
      expect(created.schemas).toEqual([
        'urn:ietf:params:scim:schemas:core:2.0:User',
      ]);
      expect(created.emails).toEqual([
        { value: 'new.user@example.com', type: 'work', primary: true },
      ]);
      expect(created.meta?.location).toMatch(
        /^https?:\/\/[^/]+\/scim\/v2\/acme\/Users\/user-2$/,
      );
    });
  });

  describe('attributes and excludedAttributes', () => {
    const withProfile = () =>
      setup(
        makeUser({
          scimExternalId: 'obj-1',
          scimProfile: {
            title: 'Engineer',
            enterprise: { department: 'Research', manager: 'm-1' },
          },
        }),
      );

    it('returns only the asked attributes, plus id, schemas, meta and userName', async () => {
      const { service } = withProfile();
      const user = await service.findById(realm, 'user-1', {
        attributes: [
          'NAME.givenName',
          `${ENTERPRISE}:department`,
          'emails.value',
        ],
      });
      expect(Object.keys(user).sort()).toEqual(
        [
          'emails',
          'id',
          'meta',
          'name',
          'schemas',
          'userName',
          ENTERPRISE,
        ].sort(),
      );
      expect(user.name).toEqual({ givenName: 'Jane' });
      expect(user.emails).toEqual([{ value: 'jdoe@example.com' }]);
      expect(user[ENTERPRISE]).toEqual({ department: 'Research' });
    });

    it('leaves out excluded attributes but never userName or id', async () => {
      const { service } = withProfile();
      const user = await service.findById(realm, 'user-1', {
        excludedAttributes: ['emails', 'userName', 'id', ENTERPRISE, 'title'],
      });
      expect(user).not.toHaveProperty('emails');
      expect(user).not.toHaveProperty(ENTERPRISE);
      expect(user).not.toHaveProperty('title');
      expect(user.userName).toBe('jdoe');
      expect(user.id).toBe('user-1');
      expect(user.externalId).toBe('obj-1');
    });
  });
});

describe('ScimUsersService profile comparison', () => {
  it('does not write when a PUT re-sends the stored profile in another key order', async () => {
    // As PostgreSQL's JSONB returns it: its own key order.
    const { service, prisma } = setup(
      makeUser({
        scimExternalId: 'obj-1',
        scimProfile: {
          title: 'Engineer',
          displayName: 'Jane Doe',
          phoneNumbers: [{ value: '+1 555 0100', type: 'work' }],
          enterprise: { manager: 'm-1', department: 'Sales' },
        },
      }),
    );
    await service.update(realm, 'user-1', {
      schemas: [],
      externalId: 'obj-1',
      userName: 'jdoe',
      displayName: 'Jane Doe',
      title: 'Engineer',
      name: { givenName: 'Jane', familyName: 'Doe' },
      emails: [{ value: 'jdoe@example.com', primary: true }],
      phoneNumbers: [{ type: 'work', value: '+1 555 0100' }],
      [ENTERPRISE]: { department: 'Sales', manager: { value: 'm-1' } },
    });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

describe('ScimUsersService federated (LDAP) users', () => {
  const federated = (overrides: Record<string, unknown> = {}) =>
    makeUser({
      federationLink: 'ldap-provider-1',
      passwordHash: null,
      ...overrides,
    });

  it('refuses a PATCH that sets the password with 400 mutability, applying nothing', async () => {
    const { service, prisma, sessions } = setup(federated());
    const error = await scimErrorOf(
      service.patch(
        realm,
        'user-1',
        ops([
          { op: 'replace', path: 'title', value: 'Engineer' },
          { op: 'replace', value: { password: 'Ldap-passw0rd' } },
        ]),
      ),
    );
    expect(error).toMatchObject({ status: 400, scimType: 'mutability' });
    expect(error.detail).toContain('user federation');
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it('refuses it even when a local hash exists but the password differs', async () => {
    const { service, prisma } = setup(
      federated({ passwordHash: hash('Other-passw0rd') }),
    );
    const error = await scimErrorOf(
      service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', path: 'password', value: 'N3w-password' }]),
      ),
    );
    expect(error.scimType).toBe('mutability');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('treats the stored password as no change', async () => {
    const { service, prisma } = setup(
      federated({ passwordHash: hash('Same-passw0rd') }),
    );
    await service.patch(
      realm,
      'user-1',
      ops([{ op: 'replace', path: 'password', value: 'Same-passw0rd' }]),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('drops the password from a PUT (Okta password sync) and applies the rest', async () => {
    const { service, prisma, sessions } = setup(federated());
    await service.update(realm, 'user-1', {
      schemas: [],
      userName: 'jdoe',
      name: { givenName: 'Janet', familyName: 'Doe' },
      emails: [{ value: 'jdoe@example.com', primary: true }],
      password: 'Okta-synced-example-passw0rd',
    });
    const data = prisma.user.update.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data).toEqual({ firstName: 'Janet' });
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });
});

describe('ScimUsersService and a WRITABLE LDAP provider', () => {
  const federated = (overrides: Record<string, unknown> = {}) =>
    makeUser({
      federationLink: 'ldap-provider-1',
      federationExternalId: 'uuid-jdoe',
      passwordHash: null,
      ...overrides,
    });
  const ref = {
    id: 'user-1',
    username: 'jdoe',
    federationLink: 'ldap-provider-1',
    federationExternalId: 'uuid-jdoe',
  };
  const ldap = () => ({
    writableProvider: jest.fn().mockResolvedValue({ id: 'ldap-provider-1' }),
    verifyPassword: jest.fn().mockResolvedValue(false),
    writePassword: jest.fn().mockResolvedValue(true),
    renameEntry: jest.fn().mockResolvedValue(null),
    createEntry: jest.fn().mockResolvedValue(null),
    writeProfile: jest.fn().mockResolvedValue(true),
  });

  it('writes changed names and email to LDAP before saving them', async () => {
    const ldapWrite = ldap();
    const { service, prisma } = setup(federated(), {}, ldapWrite);
    await service.patch(
      realm,
      'user-1',
      ops([
        { op: 'replace', path: 'name.givenName', value: 'Janet' },
        { op: 'replace', path: 'title', value: 'Engineer' },
      ]),
    );
    expect(ldapWrite.writeProfile).toHaveBeenCalledWith(ref, {
      fields: { firstName: 'Janet' },
      custom: {},
    });
    expect(ldapWrite.writeProfile.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.user.update.mock.invocationCallOrder[0],
    );

    // A PUT clearing the email removes it in LDAP too.
    ldapWrite.writeProfile.mockClear();
    await service.update(realm, 'user-1', {
      schemas: [],
      userName: 'jdoe',
      name: { givenName: 'Janet', familyName: 'Doe' },
    });
    expect(ldapWrite.writeProfile).toHaveBeenCalledWith(ref, {
      fields: { email: null },
      custom: {},
    });
  });

  it('sends LDAP nothing when the profile is unchanged', async () => {
    const ldapWrite = ldap();
    const { service } = setup(federated(), {}, ldapWrite);
    await service.update(realm, 'user-1', {
      schemas: [],
      userName: 'jdoe',
      name: { givenName: 'Jane', familyName: 'Doe' },
      emails: [{ value: 'jdoe@example.com', primary: true }],
    });
    expect(ldapWrite.writeProfile).not.toHaveBeenCalled();
  });

  it('changes nothing when LDAP refuses the profile (502), and undoes a rename', async () => {
    const ldapWrite = ldap();
    const undo = jest.fn().mockResolvedValue(undefined);
    ldapWrite.renameEntry.mockResolvedValue({ undo });
    ldapWrite.writeProfile.mockRejectedValue(
      new LdapOperationError(
        'write',
        'object class violation (LDAP result 65)',
        65,
      ),
    );
    const { service, prisma } = setup(federated(), {}, ldapWrite);
    const refused = await scimErrorOf(
      service.patch(
        realm,
        'user-1',
        ops([
          { op: 'replace', path: 'userName', value: 'jane.doe' },
          { op: 'replace', path: 'name.familyName', value: 'Smith' },
        ]),
      ),
    );
    expect(refused.status).toBe(502);
    expect(refused.detail).toContain('object class violation');
    // Written as the renamed entry.
    expect(ldapWrite.writeProfile).toHaveBeenCalledWith(
      { ...ref, username: 'jane.doe' },
      expect.anything(),
    );
    expect(undo).toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('writes the mapped custom attributes that changed', async () => {
    const ldapWrite = ldap();
    const department = {
      id: 'attr-dept',
      name: 'department',
      displayName: 'Department',
      type: 'text',
      options: null,
    };
    const costCenter = { ...department, id: 'attr-cc', name: 'costCenter' };
    const { service, prisma } = setup(federated(), {}, ldapWrite, {
      mappings: [
        {
          scimAttribute: `${ENTERPRISE}:department`,
          idenplaneAttribute: 'attributes.department',
        },
        {
          scimAttribute: `${ENTERPRISE}:costCenter`,
          idenplaneAttribute: 'attributes.costCenter',
        },
      ],
      attributes: [department, costCenter],
      values: [
        { attributeId: 'attr-dept', value: 'Sales' },
        { attributeId: 'attr-cc', value: 'CC-1' },
      ],
    });
    await service.update(realm, 'user-1', {
      schemas: [],
      userName: 'jdoe',
      name: { givenName: 'Jane', familyName: 'Doe' },
      emails: [{ value: 'jdoe@example.com', primary: true }],
      [ENTERPRISE]: { department: 'Support', costCenter: 'CC-1' },
    } as never);
    expect(ldapWrite.writeProfile).toHaveBeenCalledWith(ref, {
      fields: {},
      custom: { department: 'Support' },
    });
    expect(ldapWrite.writeProfile.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.userAttribute.upsert.mock.invocationCallOrder[0],
    );
  });

  it('sets a PATCHed password in LDAP, never as a local hash, and signs the user out', async () => {
    const ldapWrite = ldap();
    const { service, prisma, sessions, bruteForce } = setup(
      federated(),
      {},
      ldapWrite,
    );
    await service.patch(
      realm,
      'user-1',
      ops([{ op: 'replace', path: 'password', value: 'N3w-password' }]),
    );
    expect(ldapWrite.writePassword).toHaveBeenCalledWith(ref, 'N3w-password');
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).toHaveBeenCalled();
    expect(bruteForce.resetFailures).toHaveBeenCalledWith(realm.id, 'user-1');
  });

  it('treats the directory’s current password as no change (Okta sends it on every PUT)', async () => {
    const ldapWrite = ldap();
    ldapWrite.verifyPassword.mockResolvedValue(true);
    const { service, sessions } = setup(federated(), {}, ldapWrite);
    await service.update(realm, 'user-1', {
      schemas: [],
      userName: 'jdoe',
      name: { givenName: 'Jane', familyName: 'Doe' },
      emails: [{ value: 'jdoe@example.com', primary: true }],
      password: 'Current-passw0rd',
    });
    expect(ldapWrite.writePassword).not.toHaveBeenCalled();
    expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it('checks the realm policy, and changes nothing when LDAP refuses (502)', async () => {
    const ldapWrite = ldap();
    const { service, prisma } = setup(federated(), {}, ldapWrite);
    const weak = await scimErrorOf(
      service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', path: 'password', value: 'no-digits-here' }]),
      ),
    );
    expect(weak).toMatchObject({ status: 400, scimType: 'invalidValue' });
    expect(ldapWrite.writePassword).not.toHaveBeenCalled();

    ldapWrite.writePassword.mockRejectedValue(
      new LdapOperationError(
        'write',
        'constraint violation (LDAP result 19)',
        19,
      ),
    );
    const refused = await scimErrorOf(
      service.patch(
        realm,
        'user-1',
        ops([
          { op: 'replace', path: 'title', value: 'Engineer' },
          { op: 'replace', path: 'password', value: 'N3w-password' },
        ]),
      ),
    );
    expect(refused.status).toBe(502);
    expect(refused.detail).toContain('constraint violation');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('renames the entry first, and back when the local rename fails', async () => {
    const ldapWrite = ldap();
    const undo = jest.fn().mockResolvedValue(undefined);
    ldapWrite.renameEntry.mockResolvedValue({ undo });
    const { service, prisma } = setup(federated(), {}, ldapWrite);
    prisma.user.update.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', path: 'userName', value: 'jane.doe' }]),
      ),
    ).rejects.toThrow('db down');
    expect(ldapWrite.renameEntry).toHaveBeenCalledWith(ref, 'jane.doe');
    expect(undo).toHaveBeenCalled();
  });

  it('creates a user in LDAP first when the provider syncs registrations', async () => {
    const ldapWrite = ldap();
    ldapWrite.createEntry.mockResolvedValue({
      federationId: 'ldap-provider-1',
      externalId: 'uuid-new',
      dn: 'uid=nina,ou=people',
      undo: jest.fn(),
    });
    const { service, prisma } = setup(makeUser(), {}, ldapWrite);
    await service.create(realm, {
      schemas: [],
      userName: 'nina',
      password: 'N1na-password',
    });
    expect(ldapWrite.createEntry).toHaveBeenCalledWith(
      realm.id,
      expect.objectContaining({ username: 'nina' }),
      'N1na-password',
    );
    const data = prisma.user.create.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data).toMatchObject({
      federationLink: 'ldap-provider-1',
      federationExternalId: 'uuid-new',
    });
    expect(data).not.toHaveProperty('passwordHash');
  });

  it('checks mapped values before creating the entry, and stores them on the linked user', async () => {
    const mapped = {
      mappings: [{ scimAttribute: 'locale', idenplaneAttribute: 'locale' }],
    };
    const realmLocales = {
      defaultLocale: 'en',
      supportedLocales: ['en', 'de'],
    };

    const refused = ldap();
    const first = setup(makeUser(), realmLocales, refused, mapped);
    const error = await scimErrorOf(
      first.service.create(realm, {
        schemas: [],
        userName: 'nina',
        password: 'N1na-password',
        locale: 'ja',
      } as never),
    );
    expect(error.scimType).toBe('invalidValue');
    expect(refused.createEntry).not.toHaveBeenCalled();
    expect(first.prisma.user.create).not.toHaveBeenCalled();

    const ldapWrite = ldap();
    ldapWrite.createEntry.mockResolvedValue({
      federationId: 'ldap-provider-1',
      externalId: 'uuid-new',
      dn: 'uid=nina,ou=people',
      undo: jest.fn(),
    });
    const { service, prisma } = setup(
      makeUser(),
      realmLocales,
      ldapWrite,
      mapped,
    );
    await service.create(realm, {
      schemas: [],
      userName: 'nina',
      password: 'N1na-password',
      locale: 'de',
    } as never);
    expect(ldapWrite.createEntry).toHaveBeenCalled();
    expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
      locale: 'de',
      federationLink: 'ldap-provider-1',
    });
  });
});

describe('ScimUsersService attribute mappings', () => {
  it('selects only enabled inbound and bidirectional User mappings', async () => {
    const { service, prisma } = setup();
    await service.create(realm, { schemas: [], userName: 'new.user' });
    expect(prisma.scimAttributeMapping.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          realmId: realm.id,
          resourceType: 'User',
          enabled: true,
          direction: { in: ['inbound', 'bidirectional'] },
        },
      }),
    );
  });

  const ACME = 'urn:ietf:params:scim:schemas:extension:acme:2.0:User';
  const department = {
    id: 'attr-dept',
    name: 'department',
    displayName: 'Department',
    type: 'text',
    options: null,
  };
  const level = {
    id: 'attr-level',
    name: 'level',
    displayName: 'Level',
    type: 'select',
    options: ['junior', 'senior'],
  };

  it('copies SCIM attributes into custom attributes and user fields on create', async () => {
    const { service, prisma } = setup(makeUser(), {}, undefined, {
      mappings: [
        {
          scimAttribute: `${ENTERPRISE}:department`,
          idenplaneAttribute: 'attributes.department',
        },
        {
          scimAttribute: `${ACME}:level`,
          idenplaneAttribute: 'attributes.level',
        },
        { scimAttribute: 'nickName', idenplaneAttribute: 'firstName' },
        { scimAttribute: 'preferredLanguage', idenplaneAttribute: 'locale' },
      ],
      attributes: [department, level],
    });
    await service.create(realm, {
      schemas: [],
      userName: 'new.user',
      nickName: 'Nick',
      name: { givenName: 'Nicholas' },
      emails: [{ value: 'nick@home.example', type: 'home' }],
      preferredLanguage: 'fr-FR',
      [ENTERPRISE]: { department: 'Sales' },
      [ACME]: { level: 'senior' },
    } as never);

    const data = prisma.user.create.mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data).toMatchObject({
      username: 'new.user',
      firstName: 'Nick',
      email: 'nick@home.example',
      locale: 'fr',
    });
    expect(prisma.userAttribute.upsert).toHaveBeenCalledWith({
      where: {
        userId_attributeId: { userId: 'user-2', attributeId: 'attr-dept' },
      },
      create: { userId: 'user-2', attributeId: 'attr-dept', value: 'Sales' },
      update: { value: 'Sales' },
    });
    expect(prisma.userAttribute.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          userId: 'user-2',
          attributeId: 'attr-level',
          value: 'senior',
        },
      }),
    );
  });

  it('refuses a value the custom attribute does not accept, before writing', async () => {
    const { service, prisma } = setup(makeUser(), {}, undefined, {
      mappings: [
        { scimAttribute: 'title', idenplaneAttribute: 'attributes.level' },
      ],
      attributes: [level],
    });
    const error = await scimErrorOf(
      service.create(realm, {
        schemas: [],
        userName: 'x',
        title: 'CEO',
      } as never),
    );
    expect(error).toMatchObject({ status: 400, scimType: 'invalidValue' });
    expect(error.detail).toContain("'Level' must be one of: junior, senior");
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("refuses a language that is not one of the realm's", async () => {
    const { service, prisma } = setup(
      makeUser(),
      { defaultLocale: 'en', supportedLocales: ['en', 'de'] },
      undefined,
      {
        mappings: [{ scimAttribute: 'locale', idenplaneAttribute: 'locale' }],
      },
    );
    const error = await scimErrorOf(
      service.create(realm, {
        schemas: [],
        userName: 'x',
        locale: 'ja',
      } as never),
    );
    expect(error.scimType).toBe('invalidValue');
    expect(error.detail).toContain(
      "locale 'ja' is not one of the realm's languages",
    );
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('refuses a mapped email that is not an email address', async () => {
    const { service } = setup(makeUser(), {}, undefined, {
      mappings: [{ scimAttribute: 'nickName', idenplaneAttribute: 'email' }],
    });
    const error = await scimErrorOf(
      service.create(realm, {
        schemas: [],
        userName: 'x',
        nickName: 'nope',
      } as never),
    );
    expect(error.detail).toContain('is not an email address');
  });

  it('a PUT without the attribute removes the mapped value', async () => {
    const { service, prisma } = setup(makeUser(), {}, undefined, {
      mappings: [
        {
          scimAttribute: `${ENTERPRISE}:department`,
          idenplaneAttribute: 'attributes.department',
        },
      ],
      attributes: [department],
    });
    await service.update(realm, 'user-1', {
      schemas: [],
      userName: 'jdoe',
      emails: [{ value: 'jdoe@example.com', primary: true }],
    });
    expect(prisma.userAttribute.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', attributeId: 'attr-dept' },
    });
  });

  it('a PATCH of a mapped extension is accepted and feeds the mapping only', async () => {
    const { service, prisma } = setup(makeUser(), {}, undefined, {
      mappings: [
        {
          scimAttribute: `${ACME}:level`,
          idenplaneAttribute: 'attributes.level',
        },
      ],
      attributes: [level],
    });
    await service.patch(
      realm,
      'user-1',
      ops([{ op: 'replace', path: `${ACME}:level`, value: 'junior' }]),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.userAttribute.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { value: 'junior' } }),
    );
  });

  it('a PATCH that does not touch a mapped extension leaves its value', async () => {
    const { service, prisma } = setup(makeUser(), {}, undefined, {
      mappings: [
        {
          scimAttribute: `${ACME}:level`,
          idenplaneAttribute: 'attributes.level',
        },
      ],
      attributes: [level],
    });
    await service.patch(
      realm,
      'user-1',
      ops([{ op: 'replace', path: 'name.givenName', value: 'Janet' }]),
    );
    expect(prisma.userAttribute.upsert).not.toHaveBeenCalled();
    expect(prisma.userAttribute.deleteMany).not.toHaveBeenCalled();
  });

  it('a PATCH of an unmapped extension is still refused', async () => {
    const { service } = setup();
    const error = await scimErrorOf(
      service.patch(
        realm,
        'user-1',
        ops([{ op: 'replace', path: `${ACME}:level`, value: 'junior' }]),
      ),
    );
    expect(error.scimType).toBe('invalidPath');
  });

  it('sets the locale through a mapping on PATCH', async () => {
    const { service, prisma } = setup(makeUser(), {}, undefined, {
      mappings: [
        { scimAttribute: 'preferredLanguage', idenplaneAttribute: 'locale' },
      ],
    });
    await service.patch(
      realm,
      'user-1',
      ops([{ op: 'replace', path: 'preferredLanguage', value: 'de' }]),
    );
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ locale: 'de' }),
      }),
    );
  });

  it('ignores a stored mapping that is not valid', async () => {
    const { service, prisma } = setup(makeUser(), {}, undefined, {
      mappings: [
        { scimAttribute: 'password', idenplaneAttribute: 'firstName' },
      ],
    });
    await service.create(realm, {
      schemas: [],
      userName: 'x',
      password: 'Long enough passw0rd',
    } as never);
    expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
      firstName: null,
    });
  });
});
