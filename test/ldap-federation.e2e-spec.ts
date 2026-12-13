import * as tls from 'node:tls';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { Attribute, Change, Client } from 'ldapts';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import {
  findSlapd,
  startSlapd,
  SUFFIX,
  SYNC_DN,
  SYNC_PW,
  type Slapd,
} from './helpers/slapd';
import { LdapSyncScheduler } from '../src/user-federation/ldap-sync.scheduler';
import { UserFederationService } from '../src/user-federation/user-federation.service';
import { VerificationService } from '../src/verification/verification.service';
import { LoginService } from '../src/login/login.service';
import { CryptoService } from '../src/crypto/crypto.service';
import {
  EMPTY_MEMBERSHIP_PLACEHOLDER,
  LdapClientWrapper,
} from '../src/user-federation/ldap.client';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  BrokerService,
  BrokeredUserNotCreatedException,
} from '../src/broker/broker.service';
import {
  BrokeredEmailTakenException,
  BrokeredProfileNotSavedException,
} from '../src/broker/broker-mappers.service';
import { serverText } from '../src/theme/server-messages';

/**
 * LDAP user federation against a real OpenLDAP server (slapd): full and
 * changed-users sync (add, update, disable), attribute and group mappers,
 * paged searches, failures reported as errors, the scheduler, sign-in
 * import, and realm export/import of the mappers.
 *
 * Skipped when slapd is not installed, unless REQUIRE_LDAP=1 (CI installs it).
 */
const slapdBinary = findSlapd();
if (!slapdBinary && process.env['REQUIRE_LDAP'] === '1') {
  throw new Error('REQUIRE_LDAP=1 but slapd is not installed');
}
const describeLdap = slapdBinary ? describe : describe.skip;

const REALM = 'e2e-ldap-federation';
const IMPORTED = 'e2e-ldap-federation-copy';
const PEOPLE = `ou=people,${SUFFIX}`;
const GROUPS = `ou=groups,${SUFFIX}`;
const dn = (uid: string) => `uid=${uid},${PEOPLE}`;
const USERS = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace'];

describeLdap('LDAP federation sync (e2e, OpenLDAP)', () => {
  let ctx: TestContext;
  let app: INestApplication<App>;
  let seeded: SeededRealm;
  let slapd: Slapd;
  let ldap: Client;
  let fedId: string;
  const admin = (path: string) => `/admin/realms/${REALM}${path}`;
  const api = () => request(app.getHttpServer());
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const sync = (mode?: 'full' | 'changed') =>
    api()
      .post(
        admin(`/user-federation/${fedId}/sync${mode ? `?mode=${mode}` : ''}`),
      )
      .set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const usersByName = async () =>
    new Map(
      (
        await ctx.prisma.user.findMany({
          where: { realmId: seeded.realm.id },
          include: {
            attributes: { include: { attribute: true } },
            userGroups: { include: { group: true } },
          },
        })
      ).map((u) => [u.username, u]),
    );

  beforeAll(async () => {
    slapd = await startSlapd(slapdBinary!);
    ldap = await slapd.admin();
    await ldap.add(SUFFIX, {
      objectClass: ['top', 'dcObject', 'organization'],
      o: 'Example',
      dc: 'example',
    });
    for (const ou of ['people', 'groups']) {
      await ldap.add(`ou=${ou},${SUFFIX}`, {
        objectClass: ['top', 'organizationalUnit'],
        ou,
      });
    }
    await ldap.add(SYNC_DN, {
      objectClass: ['top', 'organizationalRole', 'simpleSecurityObject'],
      cn: 'sync',
      userPassword: SYNC_PW,
    });
    for (const [i, uid] of USERS.entries()) {
      await ldap.add(dn(uid), {
        objectClass: ['top', 'person', 'organizationalPerson', 'inetOrgPerson'],
        uid,
        cn: uid,
        sn: `Surname${i}`,
        givenName: uid[0].toUpperCase() + uid.slice(1),
        mail: `${uid}@example.test`,
        departmentNumber: `D${i}`,
        userPassword: `${uid}-pw`,
      });
    }
    await ldap.add(`cn=dev,${GROUPS}`, {
      objectClass: ['top', 'groupOfNames'],
      cn: 'dev',
      member: [dn('alice'), dn('bob')],
    });
    await ldap.add(`cn=ops,${GROUPS}`, {
      objectClass: ['top', 'groupOfNames'],
      cn: 'ops',
      member: [dn('carol')],
    });

    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    for (const name of [REALM, IMPORTED]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adminEventsEnabled: true },
    });
    await ctx.prisma.customAttribute.create({
      data: {
        realmId: seeded.realm.id,
        name: 'department',
        displayName: 'Department',
      },
    });
  }, 60_000);

  afterAll(async () => {
    for (const name of [REALM, IMPORTED]) {
      await ctx?.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    await ldap?.unbind().catch(() => {});
    await ctx?.cleanup();
    await slapd?.stop();
  });

  it('the directory caps the service account: an unpaged search fails', async () => {
    const { Client: LdapClient } = await import('ldapts');
    const client = new LdapClient({ url: slapd.url });
    await client.bind(SYNC_DN, SYNC_PW);
    await expect(
      client.search(PEOPLE, { filter: '(objectClass=inetOrgPerson)' }),
    ).rejects.toMatchObject({ code: 4 }); // sizeLimitExceeded
    await client.unbind();
  });

  it('refuses WRITABLE over plain ldap:// with a clear 400', async () => {
    const res = await api()
      .post(admin('/user-federation'))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({
        name: 'writable',
        connectionUrl: slapd.url,
        bindDn: SYNC_DN,
        bindCredential: SYNC_PW,
        usersDn: PEOPLE,
        editMode: 'WRITABLE',
      })
      .expect(400);
    expect(JSON.stringify(res.body.message)).toContain(
      'editMode WRITABLE: writing to LDAP needs an encrypted connection',
    );
  });

  it('creates a provider with the default mappers and adds two more', async () => {
    const created = await api()
      .post(admin('/user-federation'))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({
        name: 'corp',
        connectionUrl: slapd.url,
        bindDn: SYNC_DN,
        bindCredential: SYNC_PW,
        usersDn: PEOPLE,
        // Below the directory's limit of 3 entries per search.
        pageSize: 2,
      })
      .expect(201);
    fedId = created.body.id;
    expect(created.body).toMatchObject({
      removeMissing: 'disable',
      pageSize: 2,
      editMode: 'READ_ONLY',
    });
    expect(
      created.body.mappers
        .map(
          (m: { ldapAttribute: string; userAttribute: string }) =>
            `${m.ldapAttribute}>${m.userAttribute}`,
        )
        .sort(),
    ).toEqual(['givenName>firstName', 'mail>email', 'sn>lastName']);

    await api()
      .post(admin(`/user-federation/${fedId}/mappers`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({
        name: 'department',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'departmentNumber',
        userAttribute: 'department',
      })
      .expect(201);
    await api()
      .post(admin(`/user-federation/${fedId}/mappers`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({
        name: 'groups',
        mapperType: 'group-ldap-mapper',
        config: { groupsDn: GROUPS },
      })
      .expect(201);
    await api()
      .post(admin(`/user-federation/${fedId}/mappers`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({
        name: 'bad',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'title',
        userAttribute: 'no-such-attribute',
      })
      .expect(400);

    const mappers = await api()
      .get(admin(`/user-federation/${fedId}/mappers`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .expect(200);
    expect(mappers.body).toHaveLength(5);
  });

  it('a full sync adds every user, page by page, with attributes and groups', async () => {
    const res = await sync().expect(201);
    expect(res.body).toMatchObject({
      mode: 'full',
      total: 7,
      added: 7,
      updated: 0,
      disabled: 0,
      skipped: 0,
      failed: 0,
      groups: { created: 2, membershipsAdded: 3, membershipsRemoved: 0 },
    });

    const users = await usersByName();
    expect([...users.keys()].filter((u) => USERS.includes(u)).sort()).toEqual(
      USERS,
    );
    const alice = users.get('alice')!;
    expect(alice).toMatchObject({
      email: 'alice@example.test',
      emailVerified: true,
      firstName: 'Alice',
      lastName: 'Surname0',
      enabled: true,
      federationLink: fedId,
    });
    expect(alice.attributes.map((a) => [a.attribute.name, a.value])).toEqual([
      ['department', 'D0'],
    ]);
    expect(alice.userGroups.map((g) => g.group.name)).toEqual(['dev']);
    // The entry's entryUUID is kept on the user.
    const [aliceEntry] = (
      await ldap.search(dn('alice'), {
        scope: 'base',
        attributes: ['entryUUID'],
      })
    ).searchEntries;
    expect(alice.federationExternalId).toBe(aliceEntry['entryUUID']);
    expect(alice.federationExternalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(users.get('carol')!.userGroups.map((g) => g.group.name)).toEqual([
      'ops',
    ]);

    const fed = await api()
      .get(admin(`/user-federation/${fedId}`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .expect(200);
    expect(fed.body).toMatchObject({
      lastSyncOk: true,
      lastSyncStatus: expect.stringContaining('7 added'),
    });
    expect(fed.body.syncStartedAt).toBeNull();

    // The sync's changes are webhook events, as the admin API's are, queued
    // in the outbox (the realm records admin events).
    const queued = await ctx.prisma.webhookEvent.findMany({
      where: { realmId: seeded.realm.id },
    });
    const count = (type: string) =>
      queued.filter((e) => e.eventType === type).length;
    expect(count('user.created')).toBe(7);
    expect(count('group.created')).toBe(2);
    expect(count('group.member_added')).toBe(3);
    const created = queued.find((e) => e.eventType === 'user.created');
    expect(created?.payload).toMatchObject({
      adminUserId: expect.any(String),
      operationType: 'CREATE',
      resourceType: 'USER_FEDERATION',
      resourcePath: `/admin/realms/${REALM}/user-federation/${fedId}/sync`,
      userId: expect.any(String),
    });
  });

  it('keeps AD group memberships across ranged reads and incomplete searches', async () => {
    const dev = `cn=dev,${GROUPS}`;
    const originalPaged = Client.prototype.searchPaginated;
    const originalSearch = Client.prototype.search;
    let incomplete = false;
    let sizeLimited = false;
    const pages = jest
      .spyOn(Client.prototype, 'searchPaginated')
      .mockImplementation(async function* (this: Client, base, options) {
        if (base !== GROUPS) {
          yield* originalPaged.call(this, base, options);
          return;
        }
        yield {
          searchEntries: [
            {
              dn: dev,
              cn: 'dev',
              member: [],
              'member;range=0-1499': [
                dn('alice'),
                ...Array.from({ length: 1499 }, (_, i) => dn(`unlinked-${i}`)),
              ],
            },
          ],
          searchReferences: [],
        };
        if (sizeLimited)
          throw Object.assign(new Error('size limit exceeded'), { code: 4 });
      });
    const ranges = jest
      .spyOn(Client.prototype, 'search')
      .mockImplementation(async function (this: Client, base, options) {
        if (base !== dev) return originalSearch.call(this, base, options);
        expect(options?.attributes).toEqual(['member;range=1500-*']);
        return {
          searchEntries: [
            { dn: dev, 'member;range=1500-*': incomplete ? [] : [dn('bob')] },
          ],
          searchReferences: [],
        };
      });
    const devMembers = async () =>
      [...(await usersByName()).values()]
        .filter((u) => u.userGroups.some((m) => m.group.name === 'dev'))
        .map((u) => u.username)
        .sort();
    try {
      await sync().expect(201);
      expect(await devMembers()).toEqual(['alice', 'bob']);
      incomplete = true;
      await sync().expect(502);
      expect(await devMembers()).toEqual(['alice', 'bob']);
      incomplete = false;
      sizeLimited = true;
      await sync().expect(502);
      expect(await devMembers()).toEqual(['alice', 'bob']);
    } finally {
      ranges.mockRestore();
      pages.mockRestore();
    }
  });

  it('recognizes an AD disable at sign-in, revokes sessions, and restores only its own disable', async () => {
    const alice = (await usersByName()).get('alice')!;
    const login = ctx.app.get(LoginService);
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { id: seeded.realm.id },
    });
    await login.createLoginSession(realm, alice);
    const apiSession = await ctx.prisma.session.create({
      data: {
        realmId: seeded.realm.id,
        userId: alice.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const refresh = await ctx.prisma.refreshToken.create({
      data: {
        sessionId: apiSession.id,
        tokenHash: 'ldap-ad-disabled-refresh',
        expiresAt: apiSession.expiresAt,
      },
    });
    let accountControl = '528';
    const originalSearch = Client.prototype.search;
    const search = jest
      .spyOn(Client.prototype, 'search')
      .mockImplementation(async function (this: Client, base, options) {
        const result = await originalSearch.call(this, base, options);
        for (const entry of result.searchEntries) {
          if (entry.dn === dn('alice'))
            entry['userAccountControl'] = accountControl;
        }
        return result;
      });
    const originalVerify = LdapClientWrapper.prototype.verifyPassword;
    const verify = jest
      .spyOn(LdapClientWrapper.prototype, 'verifyPassword')
      .mockImplementation(function (
        this: LdapClientWrapper,
        entryDn,
        password,
      ) {
        return accountControl === '528'
          ? Promise.resolve(false)
          : originalVerify.call(this, entryDn, password);
      });
    try {
      const browser = new Browser(app);
      const page = await browser.get(`/realms/${REALM}/login`);
      const post = (csrf: string) =>
        browser.post(`/realms/${REALM}/login`, {
          username: 'alice',
          password: 'alice-pw',
          _csrf: csrf,
        });
      const locked = await post(csrfFrom(page.text));
      expect(locked.headers['location']).toContain('error=');
      expect((await usersByName()).get('alice')?.enabled).toBe(true);
      expect(
        await ctx.prisma.loginSession.count({ where: { userId: alice.id } }),
      ).toBe(1);
      expect(
        await ctx.prisma.refreshToken.findUnique({ where: { id: refresh.id } }),
      ).toMatchObject({ revoked: false });

      accountControl = '514';
      const retry = await browser.get(`/realms/${REALM}/login`);
      const rejected = await post(csrfFrom(retry.text));
      expect(rejected.headers['location']).toContain('error=');
      expect((await usersByName()).get('alice')).toMatchObject({
        enabled: false,
        federationDisabled: true,
      });
      expect(
        await ctx.prisma.loginSession.count({ where: { userId: alice.id } }),
      ).toBe(0);
      expect(
        await ctx.prisma.refreshToken.findUnique({ where: { id: refresh.id } }),
      ).toBeNull();

      accountControl = '512';
      const again = await browser.get(`/realms/${REALM}/login`);
      const accepted = await post(csrfFrom(again.text));
      expect(accepted.headers['location']).toBe(`/realms/${REALM}/account`);
      expect((await usersByName()).get('alice')).toMatchObject({
        enabled: true,
        federationDisabled: null,
      });
    } finally {
      verify.mockRestore();
      search.mockRestore();
    }
  });

  it('keeps an explicit administrator disable when AD enables the linked entry', async () => {
    const alice = (await usersByName()).get('alice')!;
    await ctx.prisma.user.update({
      where: { id: alice.id },
      data: { enabled: false, federationDisabled: true },
    });
    const originalSearch = Client.prototype.search;
    const search = jest
      .spyOn(Client.prototype, 'search')
      .mockImplementation(async function (this: Client, base, options) {
        const result = await originalSearch.call(this, base, options);
        for (const entry of result.searchEntries) {
          if (entry.dn === dn('alice')) entry['userAccountControl'] = '512';
        }
        return result;
      });
    try {
      await api()
        .put(admin(`/users/${alice.id}`))
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ enabled: false })
        .expect(200);
      await expect(
        ctx.app
          .get(UserFederationService)
          .authenticateViaFederation(seeded.realm.id, 'alice', 'alice-pw'),
      ).resolves.toEqual({ authenticated: false });
      expect((await usersByName()).get('alice')).toMatchObject({
        enabled: false,
        federationDisabled: null,
      });
    } finally {
      search.mockRestore();
      await ctx.prisma.user.update({
        where: { id: alice.id },
        data: { enabled: true, federationDisabled: null },
      });
    }
  });

  it('a full sync updates changed users, disables removed ones and fixes memberships', async () => {
    await ldap.modify(
      dn('alice'),
      new Change({
        operation: 'replace',
        modification: new Attribute({ type: 'sn', values: ['Renamed'] }),
      }),
    );
    await ldap.modify(
      dn('bob'),
      new Change({
        operation: 'delete',
        modification: new Attribute({ type: 'departmentNumber', values: [] }),
      }),
    );
    await ldap.modify(
      `cn=dev,${GROUPS}`,
      new Change({
        operation: 'delete',
        modification: new Attribute({ type: 'member', values: [dn('bob')] }),
      }),
    );
    await ldap.del(dn('frank'));
    // A local user with an LDAP user's name is never taken over.
    await ldap.add(dn('localuser'), {
      objectClass: ['top', 'person', 'organizationalPerson', 'inetOrgPerson'],
      uid: 'localuser',
      cn: 'localuser',
      sn: 'Directory',
    });
    await ctx.prisma.user.create({
      data: {
        realmId: seeded.realm.id,
        username: 'localuser',
        lastName: 'Local',
      },
    });
    // modifyTimestamp has one-second precision: keep these changes out of
    // the next changed-users sync, which starts after this one.
    await sleep(1100);

    const res = await sync().expect(201);
    expect(res.body).toMatchObject({
      total: 7,
      added: 0,
      updated: 2,
      disabled: 1,
      skipped: 1,
      groups: { created: 0, membershipsAdded: 0, membershipsRemoved: 1 },
    });
    const users = await usersByName();
    expect(users.get('alice')!.lastName).toBe('Renamed');
    expect(users.get('bob')!.attributes).toEqual([]);
    expect(users.get('bob')!.userGroups).toEqual([]);
    expect(users.get('frank')!.enabled).toBe(false);
    expect(users.get('localuser')).toMatchObject({
      lastName: 'Local',
      federationLink: null,
    });
  });

  it('a changed-users sync reads only what changed since the last success', async () => {
    // modifyTimestamp has one-second precision.
    await sleep(1100);
    await ldap.modify(
      dn('carol'),
      new Change({
        operation: 'replace',
        modification: new Attribute({
          type: 'mail',
          values: ['carol.new@example.test'],
        }),
      }),
    );
    await ldap.del(dn('grace'));

    const res = await sync('changed').expect(201);
    expect(res.body).toMatchObject({
      mode: 'changed',
      total: 1,
      updated: 1,
      disabled: 0,
    });
    const users = await usersByName();
    expect(users.get('carol')!.email).toBe('carol.new@example.test');
    // Only a full sync disables.
    expect(users.get('grace')!.enabled).toBe(true);
  });

  it('imports a new LDAP user at first sign-in with the mappers', async () => {
    await ldap.add(dn('henry'), {
      objectClass: ['top', 'person', 'organizationalPerson', 'inetOrgPerson'],
      uid: 'henry',
      cn: 'henry',
      sn: 'Hall',
      mail: 'henry@example.test',
      departmentNumber: 'D9',
      userPassword: 'henry-pw',
    });
    const federation = app.get(UserFederationService);
    await expect(
      federation.authenticateViaFederation(seeded.realm.id, 'henry', 'wrong'),
    ).resolves.toEqual({ authenticated: false });
    const ok = await federation.authenticateViaFederation(
      seeded.realm.id,
      'henry',
      'henry-pw',
    );
    expect(ok.authenticated).toBe(true);
    const henry = (await usersByName()).get('henry')!;
    expect(henry).toMatchObject({
      id: ok.userId,
      lastName: 'Hall',
      email: 'henry@example.test',
      federationLink: fedId,
    });
    expect(henry.attributes.map((a) => a.value)).toEqual(['D9']);
    // The local user of the same name as an LDAP entry is not signed in
    // with the directory's password.
    await ldap.modify(
      dn('localuser'),
      new Change({
        operation: 'add',
        modification: new Attribute({
          type: 'userPassword',
          values: ['localuser-pw'],
        }),
      }),
    );
    await expect(
      federation.authenticateViaFederation(
        seeded.realm.id,
        'localuser',
        'localuser-pw',
      ),
    ).resolves.toEqual({ authenticated: false });
  });

  it('a bind failure fails the sync with 502, is recorded and audited', async () => {
    await api()
      .put(admin(`/user-federation/${fedId}`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ bindCredential: 'wrong-password' })
      .expect(200);

    const res = await sync().expect(502);
    expect(res.body.message).toMatch(/^LDAP bind failed: /);
    expect(res.body.message).toMatch(/invalid credentials/i);

    const fed = await ctx.prisma.userFederation.findUniqueOrThrow({
      where: { id: fedId },
    });
    expect(fed).toMatchObject({ lastSyncOk: false, syncStartedAt: null });
    expect(fed.lastSyncStatus).toMatch(/^LDAP bind failed/);
    // Nobody was disabled by the failed sync.
    expect((await usersByName()).get('alice')!.enabled).toBe(true);

    const event = await ctx.prisma.adminEvent.findFirst({
      where: {
        realmId: seeded.realm.id,
        resourcePath: `/admin/realms/${REALM}/user-federation/${fedId}/sync`,
        representation: { path: ['error'], equals: res.body.message },
      },
    });
    expect(event?.representation).toMatchObject({
      action: 'sync',
      trigger: 'manual',
      ok: false,
      error: expect.stringMatching(/^LDAP bind failed/),
    });
  });

  it('an unreachable server fails the sync with 502, never "0 users"', async () => {
    await api()
      .put(admin(`/user-federation/${fedId}`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({
        connectionUrl: 'ldap://127.0.0.1:1',
        bindCredential: SYNC_PW,
        connectionTimeout: 1000,
      })
      .expect(200);
    const res = await sync().expect(502);
    expect(res.body.message).toMatch(/^LDAP connection failed: /);
  });

  it('a search failure (missing users DN) fails the sync with 502', async () => {
    await api()
      .put(admin(`/user-federation/${fedId}`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ connectionUrl: slapd.url, usersDn: `ou=nobody,${SUFFIX}` })
      .expect(200);
    const res = await sync().expect(502);
    expect(res.body.message).toMatch(/^LDAP search failed: /);
    await api()
      .put(admin(`/user-federation/${fedId}`))
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ usersDn: PEOPLE })
      .expect(200);
  });

  it('the scheduler runs a due full sync on the leader', async () => {
    await ctx.prisma.userFederation.update({
      where: { id: fedId },
      data: { syncMode: 'full', syncPeriod: 60 },
    });
    await app.get(LdapSyncScheduler).runDue(new Date(Date.now() + 120_000));

    const fed = await ctx.prisma.userFederation.findUniqueOrThrow({
      where: { id: fedId },
    });
    expect(fed.lastSyncOk).toBe(true);
    // grace was deleted from LDAP before; a full sync disables her.
    expect((await usersByName()).get('grace')!.enabled).toBe(false);
    const event = await ctx.prisma.adminEvent.findFirst({
      where: { realmId: seeded.realm.id, adminUserId: 'system:ldap-sync' },
    });
    expect(event?.representation).toMatchObject({
      trigger: 'scheduled',
      ok: true,
    });
    await ctx.prisma.userFederation.update({
      where: { id: fedId },
      data: { syncMode: 'on_demand' },
    });
  });

  it('exports and imports the mappers; an old export gets the default ones', async () => {
    const exported = (
      await api()
        .get(admin('/export?includeSecrets=true'))
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(200)
    ).body;
    const fed = exported.userFederations.find(
      (f: { name: string }) => f.name === 'corp',
    );
    expect(fed).toMatchObject({
      editMode: 'READ_ONLY',
      removeMissing: 'disable',
      pageSize: 2,
    });
    expect(fed.mappers.map((m: { name: string }) => m.name)).toEqual([
      'department',
      'email',
      'first name',
      'groups',
      'last name',
    ]);

    // As a file from before 0.21.0: no mappers, editMode WRITABLE.
    const old = structuredClone(exported);
    old.realm.name = IMPORTED;
    for (const f of old.userFederations) {
      delete f.mappers;
      delete f.removeMissing;
      delete f.pageSize;
      f.editMode = 'WRITABLE';
    }
    const res = await api()
      .post('/admin/realms/import')
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send(old)
      .expect(201);
    expect(res.body.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'editMode WRITABLE refused (writing to LDAP needs an encrypted connection',
        ),
      ]),
    );
    const copy = await ctx.prisma.userFederation.findFirstOrThrow({
      where: { realm: { name: IMPORTED }, name: 'corp' },
      include: { mappers: true },
    });
    expect(copy).toMatchObject({
      editMode: 'READ_ONLY',
      // An old provider keeps its users when they leave the directory.
      removeMissing: 'ignore',
    });
    expect(copy.mappers.map((m) => m.name).sort()).toEqual([
      'email',
      'first name',
      'last name',
    ]);
  });
});

/**
 * WRITABLE providers and entry UUIDs against OpenLDAP with StartTLS (a test
 * CA the Node process is made to trust): renamed and recycled entries,
 * nested groups, and profile and password changes written to LDAP first.
 */
describeLdap('LDAP federation write-back (e2e, OpenLDAP with StartTLS)', () => {
  const W_REALM = 'e2e-ldap-writable';
  const PEOPLE_W = `ou=staff,${SUFFIX}`;
  const GROUPS_W = `ou=teams,${SUFFIX}`;
  const wdn = (uid: string) => `uid=${uid},${PEOPLE_W}`;
  const gdn = (cn: string) => `cn=${cn},${GROUPS_W}`;
  let ctx: TestContext;
  let app: INestApplication<App>;
  let seeded: SeededRealm;
  let slapd: Slapd;
  let ldap: Client;
  let fedId: string;
  let defaultCas: string[];
  const admin = (path: string) => `/admin/realms/${W_REALM}${path}`;
  const api = () => request(app.getHttpServer());
  const key = (r: request.Test) => r.set('x-admin-api-key', TEST_ADMIN_API_KEY);
  const sync = () => key(api().post(admin(`/user-federation/${fedId}/sync`)));
  const user = (username: string) =>
    ctx.prisma.user.findUniqueOrThrow({
      where: { realmId_username: { realmId: seeded.realm.id, username } },
      include: { userGroups: { include: { group: true } } },
    });
  const entryOf = async (uid: string) =>
    (
      await ldap.search(wdn(uid), {
        scope: 'base',
        attributes: ['*', 'entryUUID'],
      })
    ).searchEntries[0];
  const canBind = async (uid: string, password: string) => {
    const { Client: LdapClient } = await import('ldapts');
    const c = new LdapClient({ url: slapd.url });
    try {
      await c.bind(wdn(uid), password);
      return true;
    } catch {
      return false;
    } finally {
      await c.unbind().catch(() => {});
    }
  };
  const person = (uid: string, sn: string) => ({
    objectClass: ['top', 'person', 'organizationalPerson', 'inetOrgPerson'],
    uid,
    cn: uid,
    sn,
    mail: `${uid}@staff.example.test`,
    userPassword: `${uid}-pw`,
  });

  beforeAll(async () => {
    slapd = await startSlapd(slapdBinary!, { tls: true });
    // Trust the test CA, as an operator would add the directory's CA.
    defaultCas = tls.getCACertificates('default');
    tls.setDefaultCACertificates([...defaultCas, slapd.caPem!]);
    ldap = await slapd.admin();
    await ldap.add(SUFFIX, {
      objectClass: ['top', 'dcObject', 'organization'],
      o: 'Example',
      dc: 'example',
    });
    for (const ou of ['staff', 'teams']) {
      await ldap.add(`ou=${ou},${SUFFIX}`, {
        objectClass: ['top', 'organizationalUnit'],
        ou,
      });
    }
    for (const uid of ['ivan', 'judy', 'kim']) {
      await ldap.add(wdn(uid), person(uid, uid.toUpperCase()));
    }
    // backend ⊂ eng ⊂ all, and all ⊂ backend: a cycle.
    await ldap.add(gdn('backend'), {
      objectClass: ['top', 'groupOfNames'],
      cn: 'backend',
      member: [wdn('ivan'), gdn('all')],
    });
    await ldap.add(gdn('eng'), {
      objectClass: ['top', 'groupOfNames'],
      cn: 'eng',
      member: [gdn('backend')],
    });
    await ldap.add(gdn('all'), {
      objectClass: ['top', 'groupOfNames'],
      cn: 'all',
      member: [gdn('eng'), wdn('kim')],
    });

    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: W_REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(W_REALM);
  }, 60_000);

  afterAll(async () => {
    await ctx?.prisma.realm
      .delete({ where: { name: W_REALM } })
      .catch(() => {});
    await ldap?.unbind().catch(() => {});
    await ctx?.cleanup();
    await slapd?.stop();
    if (defaultCas) tls.setDefaultCACertificates(defaultCas);
  });

  it('creates a WRITABLE provider over StartTLS', async () => {
    const body = {
      name: 'staff',
      connectionUrl: slapd.url,
      bindDn: `cn=admin,${SUFFIX}`,
      bindCredential: 'root-test-pw',
      usersDn: PEOPLE_W,
      editMode: 'WRITABLE',
    };
    await key(api().post(admin('/user-federation')))
      .send(body)
      .expect(400);
    const created = await key(api().post(admin('/user-federation')))
      .send({ ...body, startTls: true })
      .expect(201);
    fedId = created.body.id;
    expect(created.body).toMatchObject({
      editMode: 'WRITABLE',
      startTls: true,
    });
    await key(
      api().post(admin(`/user-federation/${fedId}/test-connection`)),
    ).expect((res) => expect(res.body).toEqual({ success: true }));
    await key(api().post(admin(`/user-federation/${fedId}/mappers`)))
      .send({
        name: 'teams',
        mapperType: 'group-ldap-mapper',
        config: { groupsDn: GROUPS_W, nestedGroups: true },
      })
      .expect(201);
  });

  it('syncs the users with their entryUUID and nested group memberships', async () => {
    const res = await sync().expect(201);
    expect(res.body).toMatchObject({ added: 3, failed: 0 });
    const ivan = await user('ivan');
    expect(ivan.federationExternalId).toBe(
      (await entryOf('ivan'))['entryUUID'],
    );
    // ivan is in backend, backend in eng, eng in all (and all in backend).
    expect(ivan.userGroups.map((g) => g.group.name).sort()).toEqual([
      'all',
      'backend',
      'eng',
    ]);
    expect(
      (await user('kim')).userGroups.map((g) => g.group.name).sort(),
    ).toEqual(['all', 'backend', 'eng']);
    expect((await user('judy')).userGroups).toEqual([]);
  });

  it('keeps the user of an entry renamed in LDAP, at sync and at sign-in', async () => {
    const before = await user('ivan');
    await ldap.modifyDN(wdn('ivan'), 'uid=ivan.petrov');
    expect((await entryOf('ivan.petrov'))['entryUUID']).toBe(
      before.federationExternalId,
    );

    // Sign-in with the new name, before any sync: the same account.
    const federation = app.get(UserFederationService);
    await expect(
      federation.authenticateViaFederation(
        seeded.realm.id,
        'ivan.petrov',
        'ivan-pw',
      ),
    ).resolves.toEqual({ authenticated: true, userId: before.id });
    expect((await user('ivan.petrov')).id).toBe(before.id);

    const res = await sync().expect(201);
    expect(res.body).toMatchObject({ added: 0, disabled: 0 });
    expect((await user('ivan.petrov')).enabled).toBe(true);
  });

  it('never gives a former user’s account to a new entry with the same username', async () => {
    const old = await user('judy');
    await ldap.del(wdn('judy'));
    await ldap.add(wdn('judy'), person('judy', 'NEW'));

    const federation = app.get(UserFederationService);
    await expect(
      federation.authenticateViaFederation(seeded.realm.id, 'judy', 'judy-pw'),
    ).resolves.toEqual({ authenticated: false });

    const res = await sync().expect(201);
    expect(res.body).toMatchObject({ added: 0, skipped: 1, disabled: 1 });
    expect(await user('judy')).toMatchObject({
      id: old.id,
      lastName: 'JUDY',
      enabled: false,
    });
  });

  it('writes a profile change to LDAP before saving it', async () => {
    const kim = await user('kim');
    await key(api().put(admin(`/users/${kim.id}`)))
      .send({ lastName: 'Written', firstName: 'Kim' })
      .expect(200);
    expect(await entryOf('kim')).toMatchObject({
      sn: 'Written',
      givenName: 'Kim',
    });
    expect((await user('kim')).lastName).toBe('Written');
  });

  it('saves nothing locally when LDAP refuses the change (502)', async () => {
    const kim = await user('kim');
    // sn is required by inetOrgPerson: LDAP refuses to remove it.
    const res = await key(api().put(admin(`/users/${kim.id}`)))
      .send({ lastName: '' })
      .expect(502);
    expect(res.body.message).toMatch(
      /^LDAP write failed: object class violation/,
    );
    expect((await user('kim')).lastName).toBe('Written');
    expect((await entryOf('kim'))['sn']).toBe('Written');
  });

  it('sets an admin reset password in LDAP only', async () => {
    const kim = await user('kim');
    await key(api().put(admin(`/users/${kim.id}/reset-password`)))
      .send({ password: 'Kim-new-Passw0rd!' })
      .expect((res) => expect(res.status).toBeLessThan(300));
    expect(await canBind('kim', 'Kim-new-Passw0rd!')).toBe(true);
    expect(await canBind('kim', 'kim-pw')).toBe(false);
    expect((await user('kim')).passwordHash).toBeNull();
    // The password the directory holds signs the user in.
    await expect(
      app
        .get(UserFederationService)
        .authenticateViaFederation(seeded.realm.id, 'kim', 'Kim-new-Passw0rd!'),
    ).resolves.toEqual({ authenticated: true, userId: kim.id });
  });

  it('sets a password reset by email link in LDAP', async () => {
    const ivan = await user('ivan.petrov');
    const token = await app
      .get(VerificationService)
      .createEmailToken(ivan.id, ivan.email!, 'password_reset', 3600);
    const browser = new Browser(app);
    const form = await browser.get(
      `/realms/${W_REALM}/reset-password?token=${token}`,
    );
    expect(form.status).toBe(200);
    const res = await browser.post(`/realms/${W_REALM}/reset-password`, {
      token: token!,
      password: 'Ivan-new-Passw0rd!',
      confirmPassword: 'Ivan-new-Passw0rd!',
      _csrf: csrfFrom(form.text),
    });
    expect(res.headers['location']).toContain('/login?info=');
    expect(await canBind('ivan.petrov', 'Ivan-new-Passw0rd!')).toBe(true);
    expect((await user('ivan.petrov')).passwordHash).toBeNull();
  });

  it('refuses to write over a connection without TLS, and changes nothing', async () => {
    const kim = await user('kim');
    // As if StartTLS had been turned off behind the API's back.
    await ctx.prisma.userFederation.update({
      where: { id: fedId },
      data: { startTls: false },
    });
    const res = await key(api().put(admin(`/users/${kim.id}/reset-password`)))
      .send({ password: 'Plain-text-Passw0rd!' })
      .expect(502);
    expect(res.body.message).toContain('needs an encrypted connection');
    expect(await canBind('kim', 'Kim-new-Passw0rd!')).toBe(true);
    await ctx.prisma.userFederation.update({
      where: { id: fedId },
      data: { startTls: true },
    });
  });

  const membersOf = async (cn: string) =>
    ([] as string[]).concat(
      ((await ldap.search(gdn(cn), { scope: 'base', attributes: ['member'] }))
        .searchEntries[0]['member'] as string | string[]) ?? [],
    );
  const groupId = async (name: string) =>
    (
      await ctx.prisma.group.findFirstOrThrow({
        where: { realmId: seeded.realm.id, name },
      })
    ).id;
  const withoutTls = async (fn: () => Promise<void>) => {
    await ctx.prisma.userFederation.update({
      where: { id: fedId },
      data: { startTls: false },
    });
    try {
      await fn();
    } finally {
      await ctx.prisma.userFederation.update({
        where: { id: fedId },
        data: { startTls: true },
      });
    }
  };
  const exists = async (uid: string) =>
    ldap
      .search(wdn(uid), { scope: 'base' })
      .then(() => true)
      .catch(() => false);

  it('writes a group membership to LDAP first; the last member leaves a placeholder', async () => {
    await ldap.add(gdn('qa'), {
      objectClass: ['top', 'groupOfNames'],
      cn: 'qa',
      member: [wdn('kim')],
    });
    await sync().expect(201);
    const qa = await groupId('qa');
    const ivan = await user('ivan.petrov');
    const kim = await user('kim');
    expect(kim.userGroups.map((g) => g.group.name)).toContain('qa');

    await key(api().put(admin(`/users/${ivan.id}/groups/${qa}`))).expect(
      (res) => expect(res.status).toBeLessThan(300),
    );
    expect((await membersOf('qa')).sort()).toEqual(
      [wdn('ivan.petrov'), wdn('kim')].sort(),
    );
    expect(
      (await user('ivan.petrov')).userGroups.map((g) => g.group.name),
    ).toContain('qa');

    await key(api().delete(admin(`/users/${kim.id}/groups/${qa}`))).expect(
      (res) => expect(res.status).toBeLessThan(300),
    );
    expect(await membersOf('qa')).toEqual([wdn('ivan.petrov')]);
    // groupOfNames needs a member: the last one leaves a placeholder ...
    await key(api().delete(admin(`/users/${ivan.id}/groups/${qa}`))).expect(
      (res) => expect(res.status).toBeLessThan(300),
    );
    expect(await membersOf('qa')).toEqual([EMPTY_MEMBERSHIP_PLACEHOLDER]);
    expect(await ctx.prisma.userGroup.count({ where: { groupId: qa } })).toBe(
      0,
    );
    // ... which the next member replaces.
    await key(api().put(admin(`/users/${kim.id}/groups/${qa}`))).expect((res) =>
      expect(res.status).toBeLessThan(300),
    );
    expect(await membersOf('qa')).toEqual([wdn('kim')]);

    // When LDAP refuses, nothing changes locally.
    await withoutTls(async () => {
      await key(api().put(admin(`/users/${ivan.id}/groups/${qa}`))).expect(502);
      await key(api().delete(admin(`/users/${kim.id}/groups/${qa}`))).expect(
        502,
      );
    });
    expect(await membersOf('qa')).toEqual([wdn('kim')]);
    expect(
      (await ctx.prisma.userGroup.findMany({ where: { groupId: qa } })).map(
        (m) => m.userId,
      ),
    ).toEqual([kim.id]);
  });

  it('creates and deletes entries only with sync registrations on', async () => {
    // Off (the default): a new user stays local.
    const local = await key(api().post(admin('/users')))
      .send({ username: 'olga', password: 'Olga-Passw0rd-1!' })
      .expect(201);
    expect(await exists('olga')).toBe(false);
    expect(
      await ctx.prisma.user.findUniqueOrThrow({ where: { id: local.body.id } }),
    ).toMatchObject({ federationLink: null });

    const updated = await key(api().put(admin(`/user-federation/${fedId}`)))
      .send({ syncRegistrations: true })
      .expect(200);
    expect(updated.body).toMatchObject({ syncRegistrations: true });

    const leo = await key(api().post(admin('/users')))
      .send({
        username: 'leo',
        email: 'leo@staff.example.test',
        firstName: 'Leo',
        lastName: 'Lion',
        password: 'Leo-Passw0rd-1!',
      })
      .expect(201);
    const entry = await entryOf('leo');
    expect(entry).toMatchObject({
      uid: 'leo',
      cn: 'Leo Lion',
      sn: 'Lion',
      givenName: 'Leo',
      mail: 'leo@staff.example.test',
    });
    expect(await canBind('leo', 'Leo-Passw0rd-1!')).toBe(true);
    expect(await user('leo')).toMatchObject({
      id: leo.body.id,
      federationLink: fedId,
      federationExternalId: entry['entryUUID'],
      passwordHash: null,
    });

    // No last name: sn (required) is a single space, read back as none.
    await key(api().post(admin('/users')))
      .send({ username: 'mia', email: 'mia@staff.example.test' })
      .expect(201);
    expect((await entryOf('mia'))['sn']).toBe(' ');
    await sync().expect(201);
    expect((await user('mia')).lastName).toBeNull();

    // A name the directory already has: 409, and nothing local.
    await ldap.add(wdn('nina'), person('nina', 'NINA'));
    await key(api().post(admin('/users')))
      .send({ username: 'nina' })
      .expect(409);
    expect(
      await ctx.prisma.user.findFirst({
        where: { realmId: seeded.realm.id, username: 'nina' },
      }),
    ).toBeNull();

    // When LDAP refuses, the user is not created, nor deleted.
    await withoutTls(async () => {
      await key(api().post(admin('/users')))
        .send({ username: 'oscar' })
        .expect(502);
      await key(api().delete(admin(`/users/${leo.body.id}`))).expect(502);
    });
    expect(
      await ctx.prisma.user.findFirst({
        where: { realmId: seeded.realm.id, username: 'oscar' },
      }),
    ).toBeNull();
    expect(await exists('oscar')).toBe(false);
    expect(await exists('leo')).toBe(true);

    await key(api().delete(admin(`/users/${leo.body.id}`))).expect((res) =>
      expect(res.status).toBeLessThan(300),
    );
    expect(await exists('leo')).toBe(false);
    expect(
      await ctx.prisma.user.findUnique({ where: { id: leo.body.id } }),
    ).toBeNull();
  });

  it('self-registration creates the entry, on the sign-up page and by API', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { registrationAllowed: true },
    });
    const signUp = async (username: string) => {
      const browser = new Browser(app);
      const page = await browser.get(`/realms/${W_REALM}/register`);
      expect(page.status).toBe(200);
      return browser.post(`/realms/${W_REALM}/register`, {
        _csrf: csrfFrom(page.text),
        username,
        email: `${username}@staff.example.test`,
        password: 'Pia-Passw0rd-1!',
        confirmPassword: 'Pia-Passw0rd-1!',
      });
    };

    const res = await signUp('pia');
    expect(res.status).toBe(302);
    expect(res.headers['location']).toContain(`/realms/${W_REALM}/login?info=`);
    expect(await canBind('pia', 'Pia-Passw0rd-1!')).toBe(true);
    expect(await user('pia')).toMatchObject({
      federationLink: fedId,
      federationExternalId: (await entryOf('pia'))['entryUUID'],
      passwordHash: null,
    });

    // A name only the directory has: refused, and nothing local.
    const taken = await signUp('nina');
    expect(taken.status).toBe(400);
    expect(taken.text).toContain(
      'An account with that username or email already exists.',
    );
    expect(
      await ctx.prisma.user.findFirst({
        where: { realmId: seeded.realm.id, username: 'nina' },
      }),
    ).toBeNull();

    await api()
      .post(`/realms/${W_REALM}/registration/register`)
      .send({
        username: 'quinn',
        email: 'quinn@staff.example.test',
        password: 'Quinn-Passw0rd-1!',
      })
      .expect((r) => expect(r.status).toBeLessThan(300));
    expect(await canBind('quinn', 'Quinn-Passw0rd-1!')).toBe(true);
    expect((await user('quinn')).federationLink).toBe(fedId);
  });

  it('SCIM sets the password in LDAP and renames the entry', async () => {
    await key(api().patch(admin('')))
      .send({ scimEnabled: true })
      .expect(200);
    const scimToken = (
      (
        await key(api().post(admin('/scim/tokens')))
          .send({ name: 'e2e-ldap' })
          .expect(201)
      ).body as { token: string }
    ).token;
    const mia = await user('mia');
    const uuid = mia.federationExternalId;
    const SCIM_JSON = 'application/scim+json';
    const patch = (ops: unknown[]) =>
      api()
        .patch(`/scim/v2/${W_REALM}/Users/${mia.id}`)
        .set('Authorization', `Bearer ${scimToken}`)
        .set('Accept', SCIM_JSON)
        .set('Content-Type', SCIM_JSON)
        .send(
          JSON.stringify({
            schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
            Operations: ops,
          }),
        );

    await patch([
      { op: 'Replace', path: 'password', value: 'Mia-Passw0rd-1!' },
    ]).expect(200);
    expect(await canBind('mia', 'Mia-Passw0rd-1!')).toBe(true);
    expect((await user('mia')).passwordHash).toBeNull();

    await patch([
      { op: 'Replace', path: 'userName', value: 'mia.wong' },
    ]).expect(200);
    expect(await exists('mia')).toBe(false);
    expect((await entryOf('mia.wong'))['entryUUID']).toBe(uuid);
    expect(await canBind('mia.wong', 'Mia-Passw0rd-1!')).toBe(true);
    expect((await user('mia.wong')).id).toBe(mia.id);
  });

  const SCIM_JSON = 'application/scim+json';
  const ENTERPRISE =
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
  /** A SCIM client of the realm, with a token of its own. */
  const scimClient = async (name: string) => {
    const token = (
      (
        await key(api().post(admin('/scim/tokens')))
          .send({ name })
          .expect(201)
      ).body as { token: string }
    ).token;
    return (method: 'put' | 'patch', path: string, body: unknown) =>
      api()
        [method](`/scim/v2/${W_REALM}${path}`)
        .set('Authorization', `Bearer ${token}`)
        .set('Accept', SCIM_JSON)
        .set('Content-Type', SCIM_JSON)
        .send(JSON.stringify(body));
  };
  const patchOp = (ops: unknown[]) => ({
    schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
    Operations: ops,
  });

  it('SCIM writes the profile of a linked user to LDAP first', async () => {
    const department = await ctx.prisma.customAttribute.create({
      data: {
        realmId: seeded.realm.id,
        name: 'department',
        displayName: 'Department',
      },
    });
    await key(api().post(admin(`/user-federation/${fedId}/mappers`)))
      .send({
        name: 'department',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'departmentNumber',
        userAttribute: 'department',
      })
      .expect(201);
    await ctx.prisma.scimAttributeMapping.create({
      data: {
        realmId: seeded.realm.id,
        resourceType: 'User',
        scimAttribute: `${ENTERPRISE}:department`,
        idenplaneAttribute: 'attributes.department',
      },
    });
    const send = await scimClient('e2e-ldap-profile');
    const kim = await user('kim');

    await send(
      'patch',
      `/Users/${kim.id}`,
      patchOp([{ op: 'replace', path: 'name.givenName', value: 'Kimberly' }]),
    ).expect(200);
    expect((await entryOf('kim'))['givenName']).toBe('Kimberly');
    expect((await user('kim')).firstName).toBe('Kimberly');

    await send('put', `/Users/${kim.id}`, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', ENTERPRISE],
      userName: 'kim',
      name: { givenName: 'Kimberly', familyName: 'Lee' },
      emails: [{ value: kim.email, primary: true }],
      [ENTERPRISE]: { department: 'QA' },
    }).expect(200);
    expect(await entryOf('kim')).toMatchObject({
      sn: 'Lee',
      departmentNumber: 'QA',
    });
    expect((await user('kim')).lastName).toBe('Lee');
    expect(
      await ctx.prisma.userAttribute.findFirst({
        where: { userId: kim.id, attributeId: department.id },
      }),
    ).toMatchObject({ value: 'QA' });

    // sn is required by inetOrgPerson: LDAP refuses to remove it, and
    // nothing changes here either.
    const refused = await send(
      'patch',
      `/Users/${kim.id}`,
      patchOp([{ op: 'remove', path: 'name.familyName' }]),
    ).expect(502);
    expect(refused.body.detail).toMatch(/object class violation/);
    expect((await user('kim')).lastName).toBe('Lee');
    expect((await entryOf('kim'))['sn']).toBe('Lee');
  });

  it('SCIM group membership changes are written to LDAP first', async () => {
    const send = await scimClient('e2e-ldap-groups');
    const qa = await groupId('qa');
    const ivan = await user('ivan.petrov');
    const kim = await user('kim');
    const localMembers = async () =>
      (await ctx.prisma.userGroup.findMany({ where: { groupId: qa } })).map(
        (m) => m.userId,
      );
    expect(await membersOf('qa')).toEqual([wdn('kim')]);

    await send(
      'patch',
      `/Groups/${qa}`,
      patchOp([
        { op: 'add', path: 'members', value: [{ value: ivan.id }] },
        { op: 'remove', path: 'members', value: [{ value: kim.id }] },
      ]),
    ).expect(204);
    expect(await membersOf('qa')).toEqual([wdn('ivan.petrov')]);
    expect(await localMembers()).toEqual([ivan.id]);

    // A PUT replaces the members.
    await send('put', `/Groups/${qa}`, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
      displayName: 'qa',
      members: [{ value: kim.id }],
    }).expect(200);
    expect(await membersOf('qa')).toEqual([wdn('kim')]);
    expect(await localMembers()).toEqual([kim.id]);

    // When LDAP refuses, nothing changes locally.
    await withoutTls(async () => {
      const res = await send(
        'patch',
        `/Groups/${qa}`,
        patchOp([{ op: 'add', path: 'members', value: [{ value: ivan.id }] }]),
      ).expect(502);
      expect(res.body.detail).toContain('needs an encrypted connection');
    });
    expect(await membersOf('qa')).toEqual([wdn('kim')]);
    expect(await localMembers()).toEqual([kim.id]);

    // And a sync keeps what SCIM wrote.
    await sync().expect(201);
    expect(await localMembers()).toEqual([kim.id]);
  });

  it('a first sign-in through an identity provider creates the entry', async () => {
    const idp = await ctx.prisma.identityProvider.create({
      data: {
        realmId: seeded.realm.id,
        alias: 'e2e-ldap-idp',
        clientId: 'e2e-client',
        clientSecret: 'e2e-secret',
        authorizationUrl: 'https://idp.example.test/authorize',
        tokenUrl: 'https://idp.example.test/token',
      },
    });
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { id: seeded.realm.id },
    });
    const broker = app.get(BrokerService);
    const signIn = (sub: string, username: string) =>
      broker.resolveFederatedUser(realm, {
        idp,
        external: {
          sub,
          preferredUsername: username,
          email: `${username}@staff.example.test`,
          givenName: 'Rosa',
          familyName: 'Diaz',
        },
      });

    const rosa = await signIn('ext-rosa', 'rosa');
    const entry = await entryOf('rosa');
    expect(entry).toMatchObject({
      uid: 'rosa',
      cn: 'Rosa Diaz',
      sn: 'Diaz',
      givenName: 'Rosa',
      mail: 'rosa@staff.example.test',
    });
    expect(entry).not.toHaveProperty('userPassword');
    expect(await user('rosa')).toMatchObject({
      id: rosa.id,
      federationLink: fedId,
      federationExternalId: entry['entryUUID'],
      passwordHash: null,
    });
    // The next sign-in is the same account.
    expect((await signIn('ext-rosa', 'rosa')).id).toBe(rosa.id);

    const statusOf = (p: Promise<unknown>) =>
      p.then(
        () => 0,
        (err: unknown) => {
          expect(err).toBeInstanceOf(BrokeredUserNotCreatedException);
          return (err as BrokeredUserNotCreatedException).getStatus();
        },
      );
    // A name only the directory has: refused, and no account.
    await ldap.add(wdn('tess'), person('tess', 'TESS'));
    expect(await statusOf(signIn('ext-tess', 'tess'))).toBe(409);
    // When LDAP refuses, no account and no entry.
    await withoutTls(async () => {
      expect(await statusOf(signIn('ext-sam', 'sam'))).toBe(502);
    });
    for (const username of ['tess', 'sam']) {
      expect(
        await ctx.prisma.user.findFirst({
          where: { realmId: seeded.realm.id, username },
        }),
      ).toBeNull();
    }
    expect(await exists('sam')).toBe(false);
  });

  it('a later sign-in through an identity provider writes the profile it changes to LDAP', async () => {
    const idp = await ctx.prisma.identityProvider.findFirstOrThrow({
      where: { realmId: seeded.realm.id, alias: 'e2e-ldap-idp' },
    });
    expect(idp.syncUserProfile).toBe(true);
    await ctx.prisma.identityProviderMapper.createMany({
      data: [
        {
          identityProviderId: idp.id,
          name: 'department',
          mapperType: 'attribute',
          claim: 'department',
          target: 'department',
        },
        {
          identityProviderId: idp.id,
          name: 'nickname',
          mapperType: 'attribute',
          claim: 'nickname',
          target: 'firstName',
        },
      ],
    });
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { id: seeded.realm.id },
    });
    const broker = app.get(BrokerService);
    const signIn = (familyName: string, claims: Record<string, unknown>) =>
      broker.resolveFederatedUser(realm, {
        idp,
        external: {
          sub: 'ext-rosa',
          preferredUsername: 'rosa',
          email: 'rosa@staff.example.test',
          givenName: 'Rosa',
          familyName,
          claims,
        },
      });
    const rosa = await user('rosa');
    const department = async () =>
      (
        await ctx.prisma.userAttribute.findFirst({
          where: { userId: rosa.id, attribute: { name: 'department' } },
        })
      )?.value ?? null;

    // syncUserProfile changes the last name; the mappers set the first
    // name (over the synced one) and the department.
    await signIn('Diaz-Santiago', { nickname: 'Rosie', department: 'Ops' });
    expect(await entryOf('rosa')).toMatchObject({
      sn: 'Diaz-Santiago',
      givenName: 'Rosie',
      departmentNumber: 'Ops',
    });
    expect(await user('rosa')).toMatchObject({
      firstName: 'Rosie',
      lastName: 'Diaz-Santiago',
    });
    expect(await department()).toBe('Ops');

    // Nothing changes: the directory is not written to (a write over this
    // connection would be refused).
    await withoutTls(async () => {
      await signIn('Diaz-Santiago', { nickname: 'Rosie', department: 'Ops' });
    });

    // When LDAP refuses, the sign-in fails and nothing changes.
    await withoutTls(async () => {
      const err = await signIn('Santiago', {
        nickname: 'Rosie',
        department: 'Sales',
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BrokeredProfileNotSavedException);
      expect((err as BrokeredProfileNotSavedException).getStatus()).toBe(502);
    });
    expect(await entryOf('rosa')).toMatchObject({
      sn: 'Diaz-Santiago',
      departmentNumber: 'Ops',
    });
    expect((await user('rosa')).lastName).toBe('Diaz-Santiago');
    expect(await department()).toBe('Ops');

    // A FORCE mapper whose claim is gone takes back its value, in LDAP too.
    await signIn('Diaz-Santiago', { nickname: 'Rosie' });
    expect(await entryOf('rosa')).not.toHaveProperty('departmentNumber');
    expect(await department()).toBeNull();

    // And a sync keeps what the sign-in wrote.
    await sync().expect(201);
    expect(await user('rosa')).toMatchObject({
      firstName: 'Rosie',
      lastName: 'Diaz-Santiago',
    });
  });

  it('a later sign-in whose email another user has fails (409) before writing to LDAP', async () => {
    const idp = await ctx.prisma.identityProvider.findFirstOrThrow({
      where: { realmId: seeded.realm.id, alias: 'e2e-ldap-idp' },
    });
    expect(idp.syncUserProfile).toBe(true);
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { id: seeded.realm.id },
    });
    const kim = await user('kim');
    const rosa = await user('rosa');
    const entry = await entryOf('rosa');
    expect(kim.email).toBeTruthy();

    // The provider now sends kim's address for rosa, and a new last name.
    const err = await app
      .get(BrokerService)
      .resolveFederatedUser(realm, {
        idp,
        external: {
          sub: 'ext-rosa',
          preferredUsername: 'rosa',
          email: kim.email!,
          givenName: 'Rosa',
          familyName: 'Taken',
          claims: { nickname: 'Rosie' },
        },
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BrokeredEmailTakenException);
    expect((err as BrokeredEmailTakenException).getStatus()).toBe(409);
    expect((err as Error).message).toBe(serverText('msgEmailChangeTaken'));

    // Nothing was written: not to LDAP, not here.
    expect(await entryOf('rosa')).toEqual(entry);
    expect(await user('rosa')).toMatchObject({
      email: rosa.email,
      lastName: rosa.lastName,
    });
    expect((await user('kim')).email).toBe(kim.email);
  });

  it('a link by email that LDAP refuses to write the profile for is taken back', async () => {
    const idp = await ctx.prisma.identityProvider.create({
      data: {
        realmId: seeded.realm.id,
        alias: 'e2e-ldap-idp-link',
        clientId: 'e2e-client',
        clientSecret: 'e2e-secret',
        authorizationUrl: 'https://idp.example.test/authorize',
        tokenUrl: 'https://idp.example.test/token',
        trustEmail: true,
      },
    });
    await ctx.prisma.identityProviderMapper.create({
      data: {
        identityProviderId: idp.id,
        name: 'department',
        mapperType: 'attribute',
        syncMode: 'IMPORT',
        claim: 'department',
        target: 'department',
      },
    });
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { id: seeded.realm.id },
    });
    const kim = await user('kim');
    const before = (await entryOf('kim'))['departmentNumber'];
    expect(before).not.toBe('Support');
    const broker = app.get(BrokerService);
    const signIn = () =>
      broker.resolveFederatedUser(realm, {
        idp,
        external: {
          sub: 'ext-kim',
          email: kim.email!,
          emailVerified: true,
          preferredUsername: 'kim.at.idp',
          claims: { department: 'Support' },
        },
      });
    const link = () =>
      ctx.prisma.federatedIdentity.findFirst({
        where: { identityProviderId: idp.id, externalUserId: 'ext-kim' },
      });

    // The first sign-in links kim by email; LDAP refuses the IMPORT
    // mapper's value: the sign-in fails and the link is taken back.
    await withoutTls(async () => {
      await expect(signIn()).rejects.toBeInstanceOf(
        BrokeredProfileNotSavedException,
      );
    });
    expect(await link()).toBeNull();
    expect((await entryOf('kim'))['departmentNumber']).toBe(before);

    // The next sign-in is a first one again: the IMPORT mapper applies.
    expect((await signIn()).id).toBe(kim.id);
    expect(await link()).toMatchObject({ userId: kim.id });
    expect((await entryOf('kim'))['departmentNumber']).toBe('Support');
    expect(
      await ctx.prisma.userAttribute.findFirst({
        where: { userId: kim.id, attribute: { name: 'department' } },
      }),
    ).toMatchObject({ value: 'Support' });
  });

  it('a confirmed email change is written to LDAP', async () => {
    const kim = await user('kim');
    const raw = 'e2e-ldap-email-change-token';
    await ctx.prisma.pendingAction.create({
      data: {
        tokenHash: app.get(CryptoService).sha256(raw),
        type: 'email_change',
        data: {
          userId: kim.id,
          realmId: seeded.realm.id,
          email: 'kim.new@staff.example.test',
          previousEmail: kim.email,
        },
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    const res = await api().get(
      `/realms/${W_REALM}/account/email/confirm?token=${raw}`,
    );
    expect(decodeURIComponent(String(res.headers['location']))).toContain(
      'info=',
    );
    expect((await entryOf('kim'))['mail']).toBe('kim.new@staff.example.test');
    expect((await user('kim')).email).toBe('kim.new@staff.example.test');
  });

  it('locks the account of a user renamed in LDAP, signing in with the new name', async () => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { bruteForceEnabled: true, maxLoginFailures: 2 },
    });
    const kim = await user('kim');
    await ldap.modifyDN(wdn('kim'), 'uid=kim.lee');
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { id: seeded.realm.id },
    });
    const login = app.get(LoginService);
    for (let i = 0; i < 2; i++) {
      await expect(
        login.validateCredentials(realm, 'kim.lee', 'wrong-password'),
      ).rejects.toThrow();
    }
    await expect(
      login.validateCredentials(realm, 'kim.lee', 'Kim-new-Passw0rd!'),
    ).rejects.toThrow(/temporarily locked/);
    // Still the same account, not renamed while locked.
    expect((await user('kim')).id).toBe(kim.id);
  });

  it('exports and imports the WRITABLE edit mode', async () => {
    const exported = (
      await key(api().get(admin('/export?includeSecrets=true'))).expect(200)
    ).body;
    const fed = exported.userFederations.find(
      (f: { name: string }) => f.name === 'staff',
    );
    expect(fed).toMatchObject({
      editMode: 'WRITABLE',
      startTls: true,
      syncRegistrations: true,
    });
  });
});
