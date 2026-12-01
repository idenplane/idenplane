import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { Attribute, Change, type Client } from 'ldapts';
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

  it('refuses WRITABLE with a clear 400', async () => {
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
      'writing changes back to LDAP (WRITABLE) is not supported',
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

    const events = await ctx.prisma.adminEvent.findMany({
      where: {
        realmId: seeded.realm.id,
        resourcePath: `/admin/realms/${REALM}/user-federation/${fedId}/sync`,
      },
    });
    const event = events.find(
      (e) => (e.representation as { ok?: boolean } | null)?.ok === false,
    );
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
    expect(fed).not.toHaveProperty('editMode');
    expect(fed).toMatchObject({ removeMissing: 'disable', pageSize: 2 });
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
        expect.stringContaining('editMode "WRITABLE" is not supported'),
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
