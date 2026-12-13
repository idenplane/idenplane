import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';

describe('Admin CRUD API (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;

  const REALM_NAME = 'e2e-admin-realm';
  const API_KEY_HEADER = 'x-admin-api-key';

  /** Helper: perform an admin request with the API key set. */
  const adminRequest = () => request(app.getHttpServer());
  const withKey = (req: request.Test) =>
    req.set(API_KEY_HEADER, TEST_ADMIN_API_KEY);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;

    // Ensure the realm does not already exist from a previous failed run
    await ctx.prisma.realm
      .delete({ where: { name: REALM_NAME } })
      .catch(() => {});
  });

  afterAll(async () => {
    // Final cleanup in case a test failed before the delete step
    await ctx.prisma.realm
      .delete({ where: { name: REALM_NAME } })
      .catch(() => {});
    await ctx.cleanup();
  });

  // ─── 401 WITHOUT API KEY ───────────────────────────────────

  describe('Authentication guard', () => {
    it('should return 401 when x-admin-api-key header is missing', async () => {
      await adminRequest()
        .get('/admin/realms')
        .expect(401);
    });

    it('should return 401 when x-admin-api-key header has wrong value', async () => {
      await adminRequest()
        .get('/admin/realms')
        .set(API_KEY_HEADER, 'wrong-api-key')
        .expect(401);
    });
  });

  // ─── REALMS ────────────────────────────────────────────────

  describe('Realms CRUD', () => {
    it('POST /admin/realms — should create a new realm', async () => {
      const res = await withKey(
        adminRequest()
          .post('/admin/realms')
          .send({
            name: REALM_NAME,
            displayName: 'E2E Admin Realm',
          }),
      ).expect(201);

      expect(res.body).toHaveProperty('id');
      expect(res.body).toHaveProperty('name', REALM_NAME);
      expect(res.body).toHaveProperty('displayName', 'E2E Admin Realm');
      expect(res.body).toHaveProperty('enabled', true);
    });

    it('POST /admin/realms — should return 409 for duplicate realm name', async () => {
      await withKey(
        adminRequest()
          .post('/admin/realms')
          .send({ name: REALM_NAME }),
      ).expect(409);
    });

    it('GET /admin/realms — should return all realms including the created one', async () => {
      const res = await withKey(
        adminRequest().get('/admin/realms'),
      ).expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      const found = res.body.find(
        (r: { name: string }) => r.name === REALM_NAME,
      );
      expect(found).toBeDefined();
      expect(found.displayName).toBe('E2E Admin Realm');
    });

    // /admin/... is the admin API until 1.0; nothing may tell clients it is
    // going away (up to 0.29.0 every success carried Deprecation and Sunset).
    it.each(['/admin/realms', '/admin/system/version'])(
      'GET %s — should not announce a deprecation or sunset',
      async (path) => {
        const res = await withKey(adminRequest().get(path)).expect(200);

        expect(res.headers).not.toHaveProperty('deprecation');
        expect(res.headers).not.toHaveProperty('sunset');
        expect(res.headers['link'] ?? '').not.toContain('successor-version');
      },
    );

    it('GET /admin/realms/:name — should return the realm by name', async () => {
      const res = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}`),
      ).expect(200);

      expect(res.body).toHaveProperty('name', REALM_NAME);
      expect(res.body).toHaveProperty('displayName', 'E2E Admin Realm');
    });

    it('GET /admin/realms/:name — should return 404 for non-existent realm', async () => {
      await withKey(
        adminRequest().get('/admin/realms/does-not-exist'),
      ).expect(404);
    });

    it('PUT /admin/realms/:name — should update the realm', async () => {
      const res = await withKey(
        adminRequest()
          .put(`/admin/realms/${REALM_NAME}`)
          .send({ displayName: 'Updated E2E Realm' }),
      ).expect(200);

      expect(res.body).toHaveProperty('displayName', 'Updated E2E Realm');
    });
  });

  // ─── USERS ─────────────────────────────────────────────────

  describe('Users CRUD', () => {
    let createdUserId: string;

    it('POST /admin/realms/:name/users — should create a user', async () => {
      const res = await withKey(
        adminRequest()
          .post(`/admin/realms/${REALM_NAME}/users`)
          .send({
            username: 'e2e-user',
            email: 'e2e-user@example.com',
            firstName: 'E2E',
            lastName: 'User',
            password: 'SecurePass123!',
          }),
      ).expect(201);

      expect(res.body).toHaveProperty('id');
      expect(res.body).toHaveProperty('username', 'e2e-user');
      expect(res.body).toHaveProperty('email', 'e2e-user@example.com');
      createdUserId = res.body.id;
    });

    it('GET /admin/realms/:name/users — should return the created user', async () => {
      const res = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}/users`),
      ).expect(200);

      expect(Array.isArray(res.body.users)).toBe(true);
      const found = res.body.users.find(
        (u: { username: string }) => u.username === 'e2e-user',
      );
      expect(found).toBeDefined();
      expect(found.email).toBe('e2e-user@example.com');
    });

    it('GET /admin/realms/:name/users/:id — should return a single user', async () => {
      const res = await withKey(
        adminRequest().get(
          `/admin/realms/${REALM_NAME}/users/${createdUserId}`,
        ),
      ).expect(200);

      expect(res.body).toHaveProperty('id', createdUserId);
      expect(res.body).toHaveProperty('username', 'e2e-user');
    });
  });

  // ─── CLIENTS ───────────────────────────────────────────────

  describe('Clients CRUD', () => {
    it('POST /admin/realms/:name/clients — should create a client', async () => {
      const res = await withKey(
        adminRequest()
          .post(`/admin/realms/${REALM_NAME}/clients`)
          .send({
            clientId: 'e2e-client',
            name: 'E2E Test Client',
            clientType: 'CONFIDENTIAL',
            redirectUris: ['http://localhost:4000/callback'],
            grantTypes: ['authorization_code', 'client_credentials'],
          }),
      ).expect(201);

      expect(res.body).toHaveProperty('id');
      expect(res.body).toHaveProperty('clientId', 'e2e-client');
      expect(res.body).toHaveProperty('clientSecret');
      expect(res.body.clientSecret).toBeTruthy();
    });

    it('normalizes a trailing slash on create and update and refuses origins with paths', async () => {
      const clients = `/admin/realms/${REALM_NAME}/clients`;
      const dto = { clientId: 'e2e-web-origins', clientType: 'PUBLIC' };
      const invalid = await withKey(
        adminRequest()
          .post(clients)
          .send({
            ...dto,
            webOrigins: ['https://app.example.test/path'],
          }),
      ).expect(400);
      expect(invalid.body.message).toEqual(
        expect.arrayContaining([
          expect.stringContaining('with no path, query or fragment'),
        ]),
      );

      const created = await withKey(
        adminRequest()
          .post(clients)
          .send({
            ...dto,
            webOrigins: ['https://app.example.test/', '+'],
          }),
      ).expect(201);
      expect(created.body.webOrigins).toEqual([
        'https://app.example.test',
        '+',
      ]);

      await withKey(
        adminRequest()
          .put(`${clients}/${dto.clientId}`)
          .send({
            webOrigins: ['https://other.example.test/?query=true'],
          }),
      ).expect(400);
      const updated = await withKey(
        adminRequest()
          .put(`${clients}/${dto.clientId}`)
          .send({
            webOrigins: ['https://other.example.test/'],
          }),
      ).expect(200);
      expect(updated.body.webOrigins).toEqual(['https://other.example.test']);
    });

    it('GET /admin/realms/:name/clients — should return all clients', async () => {
      const res = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}/clients`),
      ).expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      const found = res.body.find(
        (c: { clientId: string }) => c.clientId === 'e2e-client',
      );
      expect(found).toBeDefined();
    });

    it('POST /admin/realms/:name/clients — refuses a grant type the server does not support', async () => {
      const res = await withKey(
        adminRequest()
          .post(`/admin/realms/${REALM_NAME}/clients`)
          .send({
            clientId: 'e2e-client-implicit',
            clientType: 'PUBLIC',
            redirectUris: ['http://localhost:4000/callback'],
            grantTypes: ['authorization_code', 'implicit'],
          }),
      ).expect(400);

      expect(JSON.stringify(res.body)).toContain(
        'each value in grantTypes must be one of',
      );
    });

    it('PUT /admin/realms/:name/clients/:id — refuses an unknown grant type and keeps the stored ones', async () => {
      await withKey(
        adminRequest()
          .put(`/admin/realms/${REALM_NAME}/clients/e2e-client`)
          .send({ grantTypes: ['client_credentials', 'bogus'] }),
      ).expect(400);

      const res = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}/clients/e2e-client`),
      ).expect(200);
      expect(res.body.grantTypes).toEqual([
        'authorization_code',
        'client_credentials',
      ]);
    });

    it('accepts the API key, device code and alias grant types', async () => {
      const res = await withKey(
        adminRequest()
          .put(`/admin/realms/${REALM_NAME}/clients/e2e-client`)
          .send({
            grantTypes: [
              'client_credentials',
              'urn:ietf:params:oauth:grant-type:device_code',
              'device_code',
              'urn:idenplane:params:oauth:grant-type:api-key',
            ],
          }),
      ).expect(200);
      expect(res.body.grantTypes).toContain('device_code');
    });

    it('still reads, and updates other fields of, a client stored with a grant type now refused', async () => {
      const realm = await ctx.prisma.realm.findUniqueOrThrow({
        where: { name: REALM_NAME },
      });
      await ctx.prisma.client.updateMany({
        where: { realmId: realm.id, clientId: 'e2e-client' },
        data: { grantTypes: ['authorization_code', 'implicit'] },
      });

      const read = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}/clients/e2e-client`),
      ).expect(200);
      expect(read.body.grantTypes).toEqual(['authorization_code', 'implicit']);

      await withKey(
        adminRequest()
          .put(`/admin/realms/${REALM_NAME}/clients/e2e-client`)
          .send({ name: 'Renamed E2E Client' }),
      ).expect(200);
    });
  });

  // ─── ROLES ─────────────────────────────────────────────────

  describe('Roles CRUD', () => {
    it('POST /admin/realms/:name/roles — should create a realm role', async () => {
      const res = await withKey(
        adminRequest()
          .post(`/admin/realms/${REALM_NAME}/roles`)
          .send({
            name: 'e2e-admin',
            description: 'E2E administrator role',
          }),
      ).expect(201);

      expect(res.body).toHaveProperty('id');
      expect(res.body).toHaveProperty('name', 'e2e-admin');
      expect(res.body).toHaveProperty('description', 'E2E administrator role');
    });

    it('GET /admin/realms/:name/roles — should return the created role', async () => {
      const res = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}/roles`),
      ).expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      const found = res.body.find(
        (r: { name: string }) => r.name === 'e2e-admin',
      );
      expect(found).toBeDefined();
    });
  });

  // ─── ROLE ASSIGNMENT ───────────────────────────────────────

  describe('Role assignment', () => {
    it('should assign a realm role to a user', async () => {
      // First, get the user id
      const usersRes = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}/users`),
      ).expect(200);

      const user = usersRes.body.users.find(
        (u: { username: string }) => u.username === 'e2e-user',
      );
      expect(user).toBeDefined();

      // Assign the role
      const res = await withKey(
        adminRequest()
          .post(
            `/admin/realms/${REALM_NAME}/users/${user.id}/role-mappings/realm`,
          )
          .send({ roleNames: ['e2e-admin'] }),
      ).expect(200);

      expect(res.body).toHaveProperty('assigned');
      expect(Array.isArray(res.body.assigned)).toBe(true);
      expect(res.body.assigned.length).toBeGreaterThanOrEqual(1);
    });

    it('should list the assigned realm roles for the user', async () => {
      // Get the user id
      const usersRes = await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}/users`),
      ).expect(200);

      const user = usersRes.body.users.find(
        (u: { username: string }) => u.username === 'e2e-user',
      );

      const res = await withKey(
        adminRequest().get(
          `/admin/realms/${REALM_NAME}/users/${user.id}/role-mappings/realm`,
        ),
      ).expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      const roleNames = res.body.map((r: { name: string }) => r.name);
      expect(roleNames).toContain('e2e-admin');
    });
  });

  describe('Console settings requests', () => {
    const base = `/admin/realms/${REALM_NAME}`;
    const create = (path: string, body: Record<string, unknown>) =>
      withKey(adminRequest().post(base + path).send(body)).expect(201);
    const save = (path: string, body: Record<string, unknown>) =>
      withKey(adminRequest().put(base + path).send(body)).expect(200);
    const read = (path: string) =>
      withKey(adminRequest().get(base + path)).expect(200);

    it('updates a custom client scope without resending its name', async () => {
      const { body: scope } = await create('/client-scopes', {
        name: 'console-scope',
        description: 'Old description',
        protocol: 'openid-connect',
      });
      const path = `/client-scopes/${scope.id}`;
      await save(path, { description: 'New description' });
      expect((await read(path)).body).toMatchObject({
        name: scope.name,
        description: 'New description',
      });
    });

    it('saves a profile without email and clears a stored email and names', async () => {
      const profile = {
        email: null,
        emailVerified: false,
        firstName: null,
        lastName: null,
        enabled: true,
        locale: '',
      };
      const { body: noEmail } = await create('/users', { username: 'console-no-email' });
      await save(`/users/${noEmail.id}`, { ...profile, firstName: 'New name' });
      expect((await read(`/users/${noEmail.id}`)).body).toMatchObject({
        email: null,
        firstName: 'New name',
      });

      const { body: withEmail } = await create('/users', {
        username: 'console-with-email',
        email: 'clear-me@example.com',
        emailVerified: true,
        firstName: 'First',
        lastName: 'Last',
      });
      const path = `/users/${withEmail.id}`;
      await save(path, profile);
      expect((await read(path)).body).toMatchObject({
        email: null,
        emailVerified: false,
        firstName: null,
        lastName: null,
      });

      await save(path, { email: 'clear-again@example.com', emailVerified: true });
      await save(path, { email: '' });
      expect((await read(path)).body).toMatchObject({ email: null, emailVerified: false });

      const { body: blank } = await create('/users', {
        username: 'console-blank-email',
        email: '',
        firstName: '',
        lastName: '',
      });
      expect(blank).toMatchObject({ email: null, firstName: null, lastName: null });
    });

    it('moves a subgroup to the top level and clears its description', async () => {
      const { body: parent } = await create('/groups', { name: 'console-parent' });
      const { body: child } = await create('/groups', {
        name: 'console-child',
        description: 'Old description',
        parentId: parent.id,
      });
      const path = `/groups/${child.id}`;
      await save(path, { name: child.name, description: null, parentId: null });
      expect((await read(path)).body).toMatchObject({ parentId: null, description: null });
    });

    it('clears the back-channel logout URI from client settings', async () => {
      const { body: client } = await create('/clients', {
        clientId: 'console-backchannel',
        name: 'Console client',
        clientType: 'CONFIDENTIAL',
        redirectUris: ['https://client.example/callback'],
        grantTypes: ['authorization_code'],
        backchannelLogoutUri: 'https://client.example/logout',
      });
      const path = `/clients/${client.id}`;
      await save(path, {
        name: client.name,
        description: '',
        redirectUris: ['https://client.example/callback'],
        webOrigins: [],
        grantTypes: ['authorization_code'],
        requireConsent: false,
        requirePushedAuthorizationRequests: false,
        requireDpopBoundTokens: false,
        enabled: true,
        backchannelLogoutUri: null,
        backchannelLogoutSessionRequired: true,
        resourceIdentifier: null,
        baseUrl: null,
        policyEnforcementMode: client.policyEnforcementMode,
      });
      expect((await read(path)).body.backchannelLogoutUri).toBeNull();
    });

    it('clears the LDAP search filter from federation settings', async () => {
      const form = {
        name: 'console-ldap',
        enabled: true,
        priority: 0,
        connectionUrl: 'ldaps://ldap.example.com:636',
        bindDn: 'cn=bind,dc=example,dc=com',
        bindCredential: 'dummy-ldap-password',
        startTls: false,
        connectionTimeout: 5000,
        usersDn: 'ou=users,dc=example,dc=com',
        userObjectClass: 'inetOrgPerson',
        usernameLdapAttr: 'uid',
        rdnLdapAttr: 'uid',
        uuidLdapAttr: 'entryUUID',
        syncMode: 'on_demand',
        syncPeriod: 3600,
        importEnabled: true,
        removeMissing: 'ignore',
        pageSize: 500,
        editMode: 'READ_ONLY',
        syncRegistrations: false,
      };
      const { body: federation } = await create('/user-federation', {
        ...form,
        searchFilter: '(mail=*)',
      });
      const path = `/user-federation/${federation.id}`;
      await save(path, { ...form, bindCredential: '••••••', searchFilter: null });
      expect((await read(path)).body.searchFilter).toBeNull();
    });

    it('clears the optional settings of an OIDC identity provider', async () => {
      const form = {
        providerType: 'oidc',
        clientId: 'console-idp',
        clientSecret: 'dummy-idp-secret',
        authorizationUrl: 'https://idp.example.com/authorize',
        tokenUrl: 'https://idp.example.com/token',
        enabled: true,
        trustEmail: false,
        linkOnly: false,
        syncUserProfile: true,
      };
      await create('/identity-providers', {
        alias: 'console-idp',
        ...form,
        displayName: 'Console provider',
        userinfoUrl: 'https://idp.example.com/userinfo',
        jwksUrl: 'https://idp.example.com/jwks',
        issuer: 'https://idp.example.com',
        defaultScopes: 'openid profile',
      });
      const clear = {
        displayName: null,
        userinfoUrl: null,
        jwksUrl: null,
        issuer: null,
        defaultScopes: '',
      };
      const path = '/identity-providers/console-idp';
      await save(path, { ...form, clientSecret: '••••••', ...clear });
      expect((await read(path)).body).toMatchObject({
        ...clear,
        defaultScopes: 'openid email profile',
      });

      await save(path, { defaultScopes: 'openid profile' });
      await save(path, { defaultScopes: null });
      expect((await read(path)).body.defaultScopes).toBe('openid email profile');
    });

    it.each(['/service-accounts', '/nhi'])('clears the description of %s', async (collection) => {
      const nhi = collection === '/nhi';
      const { body: identity } = await create(collection, {
        name: 'console-identity',
        description: 'Old description',
        ...(nhi && { agentPurpose: 'Old purpose' }),
      });
      const path = `${collection}/${identity.id}`;
      const clear = { description: null, ...(nhi && { agentPurpose: null }) };
      await save(path, { name: identity.name, enabled: true, ...clear });
      expect((await read(path)).body).toMatchObject(clear);
    });

    it('clears organization settings and sets a brand colour only when chosen', async () => {
      const form = { name: 'Console organization', enabled: true, requireMfa: false };
      await create('/organizations', {
        ...form,
        slug: 'console-org',
        displayName: 'Old display name',
        description: 'Old description',
        logoUrl: 'https://example.com/logo.png',
      });
      const path = '/organizations/console-org';
      const clear = { displayName: null, description: null, logoUrl: null };
      await save(path, { ...form, ...clear });
      expect((await read(path)).body).toMatchObject({ ...clear, primaryColor: null });

      await withKey(adminRequest().put(base + path).send({
        ...form,
        ...clear,
        primaryColor: 'red',
      })).expect(400);
      expect((await read(path)).body.primaryColor).toBeNull();

      await save(path, { ...form, ...clear, primaryColor: '#087' });
      expect((await read(path)).body.primaryColor).toBe('#087');
      await save(path, { ...form, ...clear, primaryColor: null });
      expect((await read(path)).body.primaryColor).toBeNull();
    });

    it('rejects invalid branding colours when creating an organization', async () => {
      const form = { name: 'Console brand validation', slug: 'console-brand' };
      await withKey(adminRequest().post(base + '/organizations').send({
        ...form,
        primaryColor: '#abcdef12',
      })).expect(400);
      const { body } = await create('/organizations', { ...form, primaryColor: null });
      expect(body.primaryColor).toBeNull();
    });

    it('adds an organization member and returns their profile with joinedAt', async () => {
      await create('/organizations', { name: 'Members', slug: 'console-members' });
      const profile = {
        username: 'console-org-user',
        email: 'console-org-user@example.com',
        firstName: 'Console',
        lastName: 'User',
      };
      const { body: user } = await create('/users', profile);
      const path = '/organizations/console-members/members';
      const { body: member } = await create(path, { userId: user.id, role: 'member' });
      expect((await read(path + '?first=0&max=1')).body).toEqual([
        { ...member, user: { id: user.id, ...profile } },
      ]);
      expect(member.joinedAt).toEqual(expect.any(String));
    });

    it.each(['ops#old', 'ops?old', 'ops/old'])('deletes the exact role %s', async (name) => {
      await create('/roles', { name });
      const path = `/roles/${encodeURIComponent(name)}`;
      expect((await read(path)).body.name).toBe(name);
      await withKey(adminRequest().delete(base + path)).expect(204);
      await withKey(adminRequest().get(base + path)).expect(404);
    });

    it('clears the realm SMS sender without filling an empty provider config', async () => {
      await save('', { smsFrom: 'Example' });
      await save('', {
        smsMfaEnabled: false,
        smsProvider: 'none',
        smsFrom: null,
        smsProviderConfig: { webhookHeaders: '{}', webhookTimeout: 30000 },
        otpLength: 6,
        otpExpirySeconds: 300,
        smsMaxRequestsPerUser: 3,
        smsRateLimitWindow: 900,
      });
      expect((await read('')).body.smsFrom).toBeNull();
    });
  });

  // ─── CLEANUP: DELETE REALM ─────────────────────────────────

  describe('Realm deletion (cleanup)', () => {
    it('DELETE /admin/realms/:name — should delete the realm', async () => {
      await withKey(
        adminRequest().delete(`/admin/realms/${REALM_NAME}`),
      ).expect(204);

      // Verify it is gone
      await withKey(
        adminRequest().get(`/admin/realms/${REALM_NAME}`),
      ).expect(404);
    });
  });
});
