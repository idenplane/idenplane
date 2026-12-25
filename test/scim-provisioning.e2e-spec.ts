import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { userTokens } from './helpers/user-tokens';
import { VerificationService } from '../src/verification/verification.service.js';

/**
 * A full provisioning cycle as Microsoft Entra ID runs it, over
 * `application/scim+json`: look up by userName, create, patch with
 * capitalised op names and paths, deactivate with "False", delete. Plus the
 * group member operations Entra ID and Okta send, and the security rule
 * that deactivating a user through SCIM ends their sessions.
 */
describe('SCIM provisioning cycle (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let scimToken: string;

  const REALM = 'e2e-scim-provisioning';
  const BASE = `/scim/v2/${REALM}`;
  const TOKEN_URL = `/realms/${REALM}/protocol/openid-connect/token`;
  const CLIENT_ID = 'test-client';
  const CLIENT_SECRET = 'test-client-secret';
  const USER_PASSWORD = 'Scim-dummy-password-123!';

  const SCIM_JSON = 'application/scim+json';
  const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
  const ENTERPRISE =
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
  const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
  const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
  const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
  const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

  const http = () => request(app.getHttpServer());

  /** A SCIM request with the client's media type and bearer token. */
  const scim = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body?: unknown,
    token = scimToken,
  ) => {
    const req = http()
      [method](`${BASE}${path}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', SCIM_JSON);
    return body === undefined
      ? req
      : req.set('Content-Type', SCIM_JSON).send(JSON.stringify(body));
  };

  const patchOp = (...Operations: unknown[]) => ({
    schemas: [PATCH_SCHEMA],
    Operations,
  });

  const entraUser = (userName: string) => ({
    schemas: [USER_SCHEMA, ENTERPRISE],
    externalId: `${userName}-object-id`,
    userName,
    active: true,
    displayName: 'Ada Lovelace',
    title: 'Engineer',
    preferredLanguage: 'en-GB',
    emails: [{ primary: true, type: 'work', value: `${userName}@example.com` }],
    name: {
      formatted: 'Ada Lovelace',
      familyName: 'Lovelace',
      givenName: 'Ada',
    },
    phoneNumbers: [{ type: 'mobile', value: '+44 20 7946 0000' }],
    [ENTERPRISE]: { department: 'Research', employeeNumber: '1815' },
  });

  it('refuses a case-insensitive email collision on SCIM create and patch', async () => {
    await scim('post', '/Users', entraUser('case-address')).expect(201);
    const emails = [
      { primary: true, type: 'work', value: 'CASE-ADDRESS@example.com' },
    ];
    await scim('post', '/Users', {
      ...entraUser('case-collision'),
      emails,
    }).expect(409);
    const other = await scim('post', '/Users', entraUser('case-edit')).expect(
      201,
    );
    await scim(
      'patch',
      `/Users/${other.body.id}`,
      patchOp({
        op: 'replace',
        path: 'emails',
        value: emails,
      }),
    ).expect(409);
  });

  it('treats special characters in email addresses literally', async () => {
    await scim('post', '/Users', {
      ...entraUser('literal-one'),
      emails: [{ primary: true, value: 'ax@example.com' }],
    }).expect(201);
    await scim('post', '/Users', {
      ...entraUser('literal-two'),
      emails: [{ primary: true, value: 'a_@example.com' }],
    }).expect(201);
  });

  it('revokes verification and reset tokens on a SCIM email change', async () => {
    const created = await scim(
      'post',
      '/Users',
      entraUser('scim-mail-links'),
    ).expect(201);
    const userId = created.body.id as string;
    const verification = app.get(VerificationService);
    const email = 'scim-mail-links@example.com';
    const reset = await verification.createEmailToken(
      userId,
      email,
      'password_reset',
      3600,
    );
    const confirm = await verification.createEmailToken(
      userId,
      email,
      'email_verification',
      3600,
    );
    expect(reset).toBeTruthy();
    expect(confirm).toBeTruthy();
    await scim(
      'patch',
      `/Users/${userId}`,
      patchOp({
        op: 'replace',
        path: 'emails',
        value: [{ primary: true, value: 'scim-new-mail@example.com' }],
      }),
    ).expect(200);
    expect(
      await ctx.prisma.verificationToken.count({ where: { userId } }),
    ).toBe(0);
  });

  const signIn = async (username: string) =>
    (await userTokens(app, {
      realm: REALM,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      username: username,
      password: USER_PASSWORD,
      scope: 'openid',
    })) as { access_token: string; refresh_token: string };

  const refresh = (refreshToken: string) =>
    http().post(TOKEN_URL).type('form').send({
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: refreshToken,
    });

  const introspect = async (token: string) =>
    (
      (
        await http()
          .post(`${TOKEN_URL}/introspect`)
          .type('form')
          .send({ token, client_id: CLIENT_ID, client_secret: CLIENT_SECRET })
          .expect(200)
      ).body as { active: boolean }
    ).active;

  const setPassword = (userId: string) =>
    http()
      .put(`/admin/realms/${REALM}/users/${userId}/reset-password`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ password: USER_PASSWORD })
      .expect(204);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    await ctx.seedTestRealm(REALM);

    await http()
      .patch(`/admin/realms/${REALM}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ scimEnabled: true })
      .expect(200);

    const res = await http()
      .post(`/admin/realms/${REALM}/scim/tokens`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ name: 'e2e-entra' })
      .expect(201);
    scimToken = res.body.token as string;
    expect(res.body.scopes).toEqual([
      'users:read',
      'users:write',
      'groups:read',
      'groups:write',
    ]);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('serves discovery under the realm base URL', async () => {
    const config = await http()
      .get(`${BASE}/ServiceProviderConfig`)
      .expect(200);
    expect(config.body.schemas).toEqual([
      'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
    ]);
    expect(config.body.patch).toEqual({ supported: true });
    expect(config.body.changePassword).toEqual({ supported: true });

    const schemas = await http().get(`${BASE}/Schemas`).expect(200);
    expect(schemas.body.schemas).toEqual([LIST_SCHEMA]);
    expect(
      (schemas.body.Resources as Array<{ id: string }>).map((s) => s.id),
    ).toEqual(expect.arrayContaining([USER_SCHEMA, GROUP_SCHEMA]));
  });

  it('refuses a repeated filter with 400 invalidFilter, not 500', async () => {
    const twice = await scim(
      'get',
      `/Users?filter=${encodeURIComponent('userName eq "a"')}&filter=${encodeURIComponent('userName eq "b"')}`,
    ).expect(400);
    expect(twice.body).toMatchObject({
      scimType: 'invalidFilter',
      status: '400',
    });

    // A repeated attributes list reaches the controller as one
    // comma-joined string (the string query DTO type), which is the same
    // list written once: valid, not an error.
    await scim('get', '/Users?attributes=userName&attributes=id').expect(200);
  });

  it('runs create → get-by-filter → patch → deactivate → delete', async () => {
    const userName = 'ada@example.com';

    // Entra ID and Okta look the user up before every create.
    const before = await scim(
      'get',
      `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`,
    ).expect(200);
    expect(before.headers['content-type']).toContain(SCIM_JSON);
    expect(before.body).toEqual({
      schemas: [LIST_SCHEMA],
      totalResults: 0,
      startIndex: 1,
      itemsPerPage: 0,
      Resources: [],
    });

    const created = await scim('post', '/Users', entraUser(userName)).expect(
      201,
    );
    const id = created.body.id as string;
    expect(created.body).toMatchObject({
      schemas: [USER_SCHEMA, ENTERPRISE],
      externalId: `${userName}-object-id`,
      displayName: 'Ada Lovelace',
      [ENTERPRISE]: { department: 'Research', employeeNumber: '1815' },
      userName,
      active: true,
      name: { givenName: 'Ada', familyName: 'Lovelace' },
      emails: [
        { value: `${userName}@example.com`, type: 'work', primary: true },
      ],
      meta: { resourceType: 'User' },
    });
    expect(created.body.meta.location).toMatch(
      new RegExp(`/scim/v2/${REALM}/Users/${id}$`),
    );
    expect(created.headers['location']).toBe(created.body.meta.location);

    // SCIM's externalId must not mark the user as LDAP-federated.
    const stored = await ctx.prisma.user.findUniqueOrThrow({ where: { id } });
    expect(stored.federationLink).toBeNull();
    expect(stored.phoneNumber).toBeNull();

    // A second create is a 409 with the SCIM error body.
    const dup = await scim('post', '/Users', entraUser(userName)).expect(409);
    expect(dup.headers['content-type']).toContain(SCIM_JSON);
    expect(dup.body).toMatchObject({
      schemas: [ERROR_SCHEMA],
      status: '409',
      scimType: 'uniqueness',
    });

    // The lookup now finds it, whatever the case.
    const found = await scim(
      'get',
      `/Users?filter=${encodeURIComponent(`userName eq "ADA@example.com"`)}`,
    ).expect(200);
    expect(found.body.totalResults).toBe(1);
    expect(found.body.Resources[0].id).toBe(id);

    // Entra ID's update: capitalised ops, paths, unstored attributes.
    const patched = await scim(
      'patch',
      `/Users/${id}`,
      patchOp(
        { op: 'Replace', path: 'displayName', value: 'Ada King' },
        { op: 'Replace', path: 'name.familyName', value: 'King' },
        {
          op: 'Replace',
          path: 'emails[type eq "work"].value',
          value: 'ada.king@example.com',
        },
        { op: 'Add', path: `${ENTERPRISE}:department`, value: 'Analytics' },
        { op: 'Replace', path: 'externalId', value: 'new-object-id' },
        { op: 'Add', path: 'title', value: 'Countess' },
      ),
    ).expect(200);
    expect(patched.body).toMatchObject({
      schemas: [USER_SCHEMA, ENTERPRISE],
      externalId: 'new-object-id',
      displayName: 'Ada King',
      title: 'Countess',
      name: { givenName: 'Ada', familyName: 'King' },
      emails: [{ value: 'ada.king@example.com' }],
      active: true,
      [ENTERPRISE]: { department: 'Analytics', employeeNumber: '1815' },
    });

    // An unknown path is refused and nothing in the request is applied.
    const bad = await scim(
      'patch',
      `/Users/${id}`,
      patchOp(
        { op: 'Replace', path: 'name.givenName', value: 'Changed' },
        { op: 'Replace', path: 'notAnAttribute', value: 'x' },
      ),
    ).expect(400);
    expect(bad.body).toMatchObject({
      schemas: [ERROR_SCHEMA],
      status: '400',
      scimType: 'invalidPath',
    });
    const unchanged = await scim('get', `/Users/${id}`).expect(200);
    expect(unchanged.body.name.givenName).toBe('Ada');

    // Deactivate exactly as Entra ID does.
    const deactivated = await scim(
      'patch',
      `/Users/${id}`,
      patchOp({ op: 'Replace', path: 'active', value: 'False' }),
    ).expect(200);
    expect(deactivated.body.active).toBe(false);
    expect(
      (await ctx.prisma.user.findUniqueOrThrow({ where: { id } })).enabled,
    ).toBe(false);

    // Re-activate with a no-path replace (Okta's form).
    await scim(
      'patch',
      `/Users/${id}`,
      patchOp({ op: 'replace', value: { active: true } }),
    ).expect(200);

    // DELETE deprovisions; a missing id is a SCIM 404.
    await scim('delete', `/Users/${id}`).expect(204);
    expect(
      (await ctx.prisma.user.findUniqueOrThrow({ where: { id } })).enabled,
    ).toBe(false);
    const missing = await scim('get', '/Users/does-not-exist').expect(404);
    expect(missing.body).toMatchObject({
      schemas: [ERROR_SCHEMA],
      status: '404',
    });
  });

  it('refuses filters it cannot run with 400 invalidFilter', async () => {
    for (const filter of [
      'passwordHash sw "$"',
      'realmId eq "other"',
      '(userName eq "a")',
      'userName eq "a" and passwordHash pr',
    ]) {
      const res = await scim(
        'get',
        `/Users?filter=${encodeURIComponent(filter)}`,
      ).expect(400);
      expect(res.body).toMatchObject({
        schemas: [ERROR_SCHEMA],
        scimType: 'invalidFilter',
      });
    }
  });

  it('ends the sessions and tokens of a user SCIM deactivates', async () => {
    const userName = 'session.user@example.com';
    const created = await scim('post', '/Users', entraUser(userName)).expect(
      201,
    );
    const id = created.body.id as string;
    await setPassword(id);

    const tokens = await signIn(userName);
    expect(await introspect(tokens.access_token)).toBe(true);
    expect(await ctx.prisma.session.count({ where: { userId: id } })).toBe(1);

    await scim(
      'patch',
      `/Users/${id}`,
      patchOp({ op: 'Replace', path: 'active', value: 'False' }),
    ).expect(200);

    expect(await introspect(tokens.access_token)).toBe(false);
    const refused = await refresh(tokens.refresh_token);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('invalid_grant');
    expect(await ctx.prisma.session.count({ where: { userId: id } })).toBe(0);

    // Re-activating does not bring the old tokens back: they were revoked,
    // not just refused while the user was disabled.
    await scim(
      'patch',
      `/Users/${id}`,
      patchOp({ op: 'Replace', path: 'active', value: 'True' }),
    ).expect(200);
    expect(await introspect(tokens.access_token)).toBe(false);
    expect((await refresh(tokens.refresh_token)).status).toBe(400);

    // The user can sign in again with a fresh session.
    const again = await signIn(userName);
    expect(await introspect(again.access_token)).toBe(true);
  });

  it('ends sessions on PUT active=false and on DELETE', async () => {
    const userName = 'put.user@example.com';
    const created = await scim('post', '/Users', entraUser(userName)).expect(
      201,
    );
    const id = created.body.id as string;
    await setPassword(id);

    const first = await signIn(userName);
    await scim('put', `/Users/${id}`, {
      ...entraUser(userName),
      active: 'False',
    }).expect(200);
    expect(await ctx.prisma.session.count({ where: { userId: id } })).toBe(0);
    expect(await introspect(first.access_token)).toBe(false);

    await scim('put', `/Users/${id}`, entraUser(userName)).expect(200);
    const second = await signIn(userName);
    await scim('delete', `/Users/${id}`).expect(204);
    expect(await ctx.prisma.session.count({ where: { userId: id } })).toBe(0);
    expect(await introspect(second.access_token)).toBe(false);
  });

  it('adds, renames and removes group members as Entra ID and Okta do', async () => {
    const a = (
      await scim('post', '/Users', { schemas: [USER_SCHEMA], userName: 'm.a' })
    ).body.id as string;
    const b = (
      await scim('post', '/Users', { schemas: [USER_SCHEMA], userName: 'm.b' })
    ).body.id as string;

    const group = await scim('post', '/Groups', {
      schemas: [GROUP_SCHEMA],
      displayName: 'Engineering',
      externalId: 'entra-group-id',
    }).expect(201);
    const gid = group.body.id as string;
    expect(group.body.meta).toMatchObject({ resourceType: 'Group' });

    const members = async () =>
      (
        (await scim('get', `/Groups/${gid}`).expect(200)).body.members as
          Array<{ value: string }> | undefined
      )
        ?.map((m) => m.value)
        .sort() ?? [];

    await scim(
      'patch',
      `/Groups/${gid}`,
      patchOp({
        op: 'Add',
        path: 'members',
        value: [{ value: a }, { value: b }],
      }),
    ).expect(204);
    expect(await members()).toEqual([a, b].sort());

    // Okta: remove by filter.
    await scim(
      'patch',
      `/Groups/${gid}`,
      patchOp({ op: 'remove', path: `members[value eq "${a}"]` }),
    ).expect(204);
    expect(await members()).toEqual([b]);

    // Entra ID: remove with a value list; and rename.
    await scim(
      'patch',
      `/Groups/${gid}`,
      patchOp(
        { op: 'Remove', path: 'members', value: [{ value: b }] },
        { op: 'Replace', path: 'displayName', value: 'Platform' },
      ),
    ).expect(204);
    expect(await members()).toEqual([]);

    const byName = await scim(
      'get',
      `/Groups?filter=${encodeURIComponent('displayName eq "Platform"')}&excludedAttributes=members`,
    ).expect(200);
    expect(byName.body.totalResults).toBe(1);
    expect(byName.body.Resources[0]).not.toHaveProperty('members');
  });

  it('accepts Bulk "Operations" and answers with "Operations"', async () => {
    const res = await scim('post', '/Bulk', {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:BulkRequest'],
      Operations: [
        {
          method: 'POST',
          path: '/Users',
          bulkId: 'b1',
          data: { schemas: [USER_SCHEMA], userName: 'bulk.user' },
        },
      ],
    }).expect(200);
    expect(res.body.schemas).toEqual([
      'urn:ietf:params:scim:api:messages:2.0:BulkResponse',
    ]);
    expect(res.body.Operations).toEqual([
      expect.objectContaining({ bulkId: 'b1', method: 'POST', status: '201' }),
    ]);
  });

  it('applies attribute mappings on create, PUT and PATCH, and checks them', async () => {
    const ACME = 'urn:ietf:params:scim:schemas:extension:acme:2.0:User';
    const admin = (method: 'get' | 'post', path: string, body?: unknown) => {
      const req = http()
        [method](`/admin/realms/${REALM}${path}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY);
      return body === undefined ? req : req.send(body as object);
    };
    await admin('post', '/custom-attributes', {
      name: 'department',
      displayName: 'Department',
      type: 'text',
    }).expect(201);
    await admin('post', '/custom-attributes', {
      name: 'level',
      displayName: 'Level',
      type: 'select',
      options: ['junior', 'senior'],
    }).expect(201);

    // Checked when saved.
    for (const bad of [
      { scimAttribute: 'password', idenplaneAttribute: 'firstName' },
      { scimAttribute: 'title', idenplaneAttribute: 'passwordHash' },
      { scimAttribute: 'title', idenplaneAttribute: 'attributes.nope' },
      {
        resourceType: 'Group',
        scimAttribute: 'displayName',
        idenplaneAttribute: 'firstName',
      },
    ]) {
      await admin('post', '/scim/attribute-mappings', {
        resourceType: 'User',
        ...bad,
      }).expect(400);
    }
    for (const mapping of [
      {
        scimAttribute: `${ENTERPRISE}:department`,
        idenplaneAttribute: 'attributes.department',
      },
      {
        scimAttribute: `${ACME}:level`,
        idenplaneAttribute: 'attributes.level',
      },
      {
        scimAttribute: 'nickName',
        idenplaneAttribute: 'firstName',
        direction: 'bidirectional',
      },
      {
        scimAttribute: 'displayName',
        idenplaneAttribute: 'lastName',
        enabled: false,
      },
      {
        scimAttribute: 'title',
        idenplaneAttribute: 'lastName',
        direction: 'outbound',
      },
    ]) {
      await admin('post', '/scim/attribute-mappings', {
        resourceType: 'User',
        ...mapping,
      }).expect(201);
    }
    await admin('post', '/scim/attribute-mappings', {
      resourceType: 'User',
      scimAttribute: 'nickName',
      idenplaneAttribute: 'lastName',
    }).expect(409);

    const attributesOf = async (userId: string) =>
      Object.fromEntries(
        (
          (await admin('get', `/users/${userId}/attributes`).expect(200))
            .body as Array<{ name: string; value: string }>
        ).map((a) => [a.name, a.value]),
      );

    // Create: the enterprise extension, another extension, a user field.
    const created = await scim('post', '/Users', {
      ...entraUser('mapped.user'),
      schemas: [USER_SCHEMA, ENTERPRISE, ACME],
      nickName: 'Countess',
      [ACME]: { level: 'junior' },
    }).expect(201);
    const id = created.body.id as string;
    // The outbound row is retained, but neither field overwrites the other.
    const mappings = await admin('get', '/scim/attribute-mappings').expect(200);
    expect(mappings.body).toContainEqual(
      expect.objectContaining({ direction: 'outbound' }),
    );
    expect((await scim('get', `/Users/${id}`).expect(200)).body).toMatchObject({
      title: 'Engineer',
      name: { familyName: 'Lovelace' },
    });
    expect(await attributesOf(id)).toEqual({
      department: 'Research',
      level: 'junior',
    });
    const user = (await admin('get', `/users/${id}`).expect(200)).body as {
      firstName: string;
    };
    expect(user.firstName).toBe('Countess');

    // PATCH of the other extension (refused without a mapping) and of the
    // enterprise attribute.
    await scim(
      'patch',
      `/Users/${id}`,
      patchOp(
        { op: 'replace', path: `${ACME}:level`, value: 'senior' },
        { op: 'replace', path: `${ENTERPRISE}:department`, value: 'Sales' },
      ),
    ).expect(200);
    expect(await attributesOf(id)).toEqual({
      department: 'Sales',
      level: 'senior',
    });

    // A value the attribute refuses fails the request, and nothing changes.
    const refused = await scim(
      'patch',
      `/Users/${id}`,
      patchOp({ op: 'replace', path: `${ACME}:level`, value: 'principal' }),
    ).expect(400);
    expect(refused.body).toMatchObject({
      schemas: [ERROR_SCHEMA],
      scimType: 'invalidValue',
    });
    expect((await attributesOf(id)).level).toBe('senior');

    // PUT without the attributes: the client no longer sends them.
    await scim('put', `/Users/${id}`, {
      schemas: [USER_SCHEMA],
      userName: 'mapped.user',
      emails: [{ primary: true, value: 'mapped.user@example.com' }],
    }).expect(200);
    expect(await attributesOf(id)).toEqual({});
  });

  describe('SCIM permissions', () => {
    const tokens = () =>
      http()
        .post(`/admin/realms/${REALM}/scim/tokens`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY);
    const issue = async (name: string, scopes: string[]) => {
      const res = await tokens().send({ name, scopes }).expect(201);
      expect(res.body.scopes).toEqual(scopes);
      return res.body as { id: string; token: string };
    };
    const configure = (settings: Record<string, boolean>) =>
      http()
        .patch(`/admin/realms/${REALM}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send(settings)
        .expect(200);
    const forbidden = async (req: ReturnType<typeof scim>) => {
      const res = await req
        .expect(403)
        .expect('Content-Type', /application\/scim\+json/);
      expect(res.body).toMatchObject({
        schemas: [ERROR_SCHEMA],
        status: '403',
        detail: expect.any(String),
      });
    };

    it('rejects empty and unsupported token permissions at creation', async () => {
      for (const scopes of [[], null, ['groups:*'], ['users:read', 'other']]) {
        await tokens().send({ name: 'bad-scopes', scopes }).expect(400);
      }
    });

    it('checks stored scopes on each request, including pre-upgrade tokens', async () => {
      const { id, token } = await issue('old-token', ['users:read']);
      // The pre-1.7 default keeps the access it had.
      await ctx.prisma.scimProvisioningToken.update({
        where: { id },
        data: {
          scopes: [
            'urn:scim:schemas:core:1.0:Users',
            'urn:scim:schemas:core:1.0:Groups',
          ],
        },
      });
      await scim('get', '/Users', undefined, token).expect(200);
      await scim('get', '/Groups', undefined, token).expect(200);
      for (const scopes of [[], ['*']]) {
        await ctx.prisma.scimProvisioningToken.update({
          where: { id },
          data: { scopes },
        });
        await forbidden(scim('get', '/Users', undefined, token));
        await forbidden(
          scim('post', '/Groups', { displayName: 'Denied' }, token),
        );
      }
      await ctx.prisma.scimProvisioningToken.update({
        where: { id },
        data: { scopes: ['users:read', 'users:*'] },
      });
      await scim('get', '/Users', undefined, token).expect(200);
      await forbidden(scim('post', '/Users', { userName: 'denied' }, token));
    });

    it('allows only reads and POST searches with read scopes', async () => {
      const { token } = await issue('reader', ['users:read', 'groups:read']);
      for (const path of ['/Users', '/Groups']) {
        await scim('get', path, undefined, token).expect(200);
        await scim('post', `${path}/.search`, {}, token).expect(200);
        await forbidden(scim('post', path, {}, token));
        for (const method of ['put', 'patch', 'delete'] as const) {
          await forbidden(scim(method, `${path}/missing`, {}, token));
        }
      }
    });

    it('isolates resources and protects write responses and membership projections', async () => {
      const users = (await issue('users', ['users:read', 'users:write'])).token;
      const groups = (await issue('groups', ['groups:read', 'groups:write']))
        .token;
      const writer = (await issue('writer', ['users:write', 'groups:write']))
        .token;
      const user = await scim(
        'post',
        '/Users',
        { userName: 'restricted.user', [ENTERPRISE]: { department: 'Sales' } },
        users,
      ).expect(201);
      const uid = user.body.id as string;
      const group = await scim(
        'post',
        '/Groups',
        {
          displayName: 'Restricted',
          members: [{ value: uid }],
        },
        groups,
      ).expect(201);
      const gid = group.body.id as string;
      expect(group.body.members[0]).toMatchObject({ value: uid });
      expect(group.body.members[0]).not.toHaveProperty('display');
      await forbidden(scim('get', '/Users', undefined, groups));
      await forbidden(scim('post', '/Users', { userName: 'no' }, groups));
      await forbidden(scim('post', '/Groups/.search', {}, users));
      await forbidden(scim('delete', `/Groups/${gid}`, undefined, users));
      await forbidden(scim('post', '/Users/.search', {}, writer));
      await forbidden(scim('get', `/Groups/${gid}`, undefined, writer));
      const member = await scim(
        'get',
        `/Users/${uid}?attributes=groups`,
        undefined,
        users,
      ).expect(200);
      expect(member.body).not.toHaveProperty('groups');
      const patch = patchOp({ op: 'replace', path: 'title', value: 'Editor' });
      const changed = await scim(
        'patch',
        `/Users/${uid}?attributes=userName`,
        patch,
        writer,
      ).expect(200);
      expect(Object.keys(changed.body).sort()).toEqual([
        'id',
        'meta',
        'schemas',
      ]);
      expect(changed.body.schemas).toEqual([USER_SCHEMA]);
      const rename = patchOp({
        op: 'replace',
        path: 'displayName',
        value: 'Renamed',
      });
      const renamed = await scim(
        'patch',
        `/Groups/${gid}?attributes=members`,
        rename,
        writer,
      ).expect(200);
      expect(Object.keys(renamed.body).sort()).toEqual([
        'id',
        'meta',
        'schemas',
      ]);
      const read = await scim('get', `/Users/${uid}`).expect(200);
      expect(read.body).toMatchObject({
        title: 'Editor',
        [ENTERPRISE]: { department: 'Sales' },
        groups: [{ value: gid, display: 'Renamed' }],
      });
    });

    it('checks Bulk per operation and honours failOnErrors', async () => {
      const { token } = await issue('bulk-users', ['users:write']);
      const bulk = await scim(
        'post',
        '/Bulk',
        {
          failOnErrors: 1,
          operations: [
            {
              method: 'POST',
              bulkId: 'u',
              path: '/Users',
              data: { userName: 'bulk.allowed' },
            },
            {
              method: 'POST',
              path: '/Groups',
              data: { displayName: 'Denied', members: [{ value: 'bulkId:u' }] },
            },
            { method: 'DELETE', path: '/Users/bulkId:u' },
          ],
        },
        token,
      ).expect(200);
      expect(bulk.body.Operations).toMatchObject([
        { status: '201' },
        { status: '403', response: { status: '403', schemas: [ERROR_SCHEMA] } },
      ]);
      const stopped = await scim(
        'post',
        '/Bulk',
        {
          failOnErrors: 1,
          Operations: [
            {
              method: 'POST',
              path: '/Groups',
              data: { displayName: 'Denied', members: [{ value: 'bulkId:u' }] },
            },
            {
              method: 'POST',
              bulkId: 'u',
              path: '/Users',
              data: { userName: 'bulk.skipped' },
            },
          ],
        },
        token,
      ).expect(200);
      expect(stopped.body.Operations).toMatchObject([{ status: '403' }]);
      const skipped = await scim('post', '/Users/.search', {
        filter: 'userName eq "bulk.skipped"',
      }).expect(200);
      expect(skipped.body.totalResults).toBe(0);
    });

    it('keeps existing users writable and memberships intact with both switches off', async () => {
      const user = await scim('post', '/Users', {
        userName: 'existing.scim',
      }).expect(201);
      const path = `/Users/${user.body.id}`;
      const group = await scim('post', '/Groups', {
        displayName: 'Preserved',
        members: [{ value: user.body.id }],
      }).expect(201);
      const groupPath = `/Groups/${group.body.id}`;
      await configure({ scimUserAutocreate: false });
      try {
        await forbidden(scim('post', '/Users', { userName: 'refused.scim' }));
        await scim('get', groupPath).expect(200);
        await configure({ scimGroupSyncEnabled: false });
        await forbidden(scim('get', '/Groups'));
        await forbidden(scim('get', groupPath));
        await forbidden(scim('post', '/Groups', { displayName: 'Refused' }));
        await forbidden(scim('put', groupPath, { displayName: 'Refused' }));
        await forbidden(scim('post', '/Groups/.search', {}));
        await forbidden(
          scim('patch', groupPath, patchOp({ op: 'remove', path: 'members' })),
        );
        await forbidden(scim('delete', groupPath));
        const existing = await scim('get', path).expect(200);
        expect(existing.body).not.toHaveProperty('groups');
        const search = await scim('post', '/Users/.search', {
          filter: 'userName eq "existing.scim"',
        }).expect(200);
        expect(search.body.Resources[0]).not.toHaveProperty('groups');
        await scim('put', path, { userName: 'existing.scim' }).expect(200);
        const patch = patchOp({
          op: 'replace',
          path: 'title',
          value: 'Updated',
        });
        expect((await scim('patch', path, patch).expect(200)).body.title).toBe(
          'Updated',
        );
        const bulk = await scim('post', '/Bulk', {
          Operations: [
            {
              method: 'POST',
              path: '/Users',
              data: { userName: 'refused.bulk' },
            },
            { method: 'DELETE', path: groupPath },
            { method: 'PATCH', path, data: patch },
          ],
        }).expect(200);
        expect(bulk.body.Operations).toMatchObject([
          { status: '403', response: { schemas: [ERROR_SCHEMA] } },
          { status: '403', response: { schemas: [ERROR_SCHEMA] } },
          { status: '200' },
        ]);
        await scim('delete', path).expect(204);
        await configure({ scimUserAutocreate: true });
        await scim('post', '/Users', { userName: 'refused.scim' }).expect(201);
        await forbidden(scim('get', groupPath));
      } finally {
        await configure({
          scimUserAutocreate: true,
          scimGroupSyncEnabled: true,
        });
      }
      expect(
        (await scim('get', groupPath).expect(200)).body.members,
      ).toMatchObject([{ value: user.body.id }]);
    });

    it('keeps authentication failures at 401 and discovery public', async () => {
      await configure({ scimEnabled: false });
      try {
        const res = await scim('get', '/Users').expect(401);
        expect(res.body).toMatchObject({
          schemas: [ERROR_SCHEMA],
          status: '401',
        });
        await http().get(`${BASE}/ServiceProviderConfig`).expect(200);
      } finally {
        await configure({ scimEnabled: true });
      }
    });
  });
});
