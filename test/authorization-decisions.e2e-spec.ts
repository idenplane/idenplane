import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';

/**
 * Authorization decisions (0.21.0): an application asks the decision API
 * about the user whose access token it holds, and the server builds the
 * subject itself; a client can make its tokens depend on the realm's
 * policies (policyEnforcementMode).
 */
describe('Authorization decisions (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  const REALM = 'e2e-authz-decisions';
  const OTHER = 'e2e-authz-decisions-other';
  const DECISION = `/realms/${REALM}/authz/decision`;
  const TOKEN = (realm: string) =>
    `/realms/${realm}/protocol/openid-connect/token`;
  const POLICIES = `/admin/realms/${REALM}/policies`;
  const CLIENTS = `/admin/realms/${REALM}/clients`;
  const testClient = {
    client_id: 'test-client',
    client_secret: 'test-client-secret',
  };

  const api = () => request(app.getHttpServer());
  const admin = (req: request.Test) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const policyIds: Record<string, string> = {};
  const createPolicy = async (body: Record<string, unknown>) => {
    const res = await admin(api().post(POLICIES)).send(body).expect(201);
    policyIds[body['name'] as string] = res.body.id as string;
    return res.body.id as string;
  };

  const passwordGrant = (
    realm: string,
    client: { client_id: string; client_secret: string },
  ) =>
    api()
      .post(TOKEN(realm))
      .type('form')
      .send({
        ...client,
        grant_type: 'password',
        username: 'testuser',
        password: 'TestPassword123!',
        scope: 'openid',
      });

  let userToken: string;
  let refreshToken: string;

  const decide = (body: Record<string, unknown>, client = testClient) =>
    api()
      .post(DECISION)
      .send({ ...client, subject_token: userToken, ...body });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.seedTestRealm(OTHER);
    await ctx.prisma.realm.update({
      where: { name: REALM },
      data: { eventsEnabled: true },
    });

    // The user is an editor in the engineering department.
    const role = await ctx.prisma.role.create({
      data: { realmId: seeded.realm.id, name: 'editor' },
    });
    await ctx.prisma.userRole.create({
      data: { userId: seeded.user.id, roleId: role.id },
    });
    const department = await ctx.prisma.customAttribute.create({
      data: {
        realmId: seeded.realm.id,
        name: 'department',
        displayName: 'Department',
      },
    });
    await ctx.prisma.userAttribute.create({
      data: {
        userId: seeded.user.id,
        attributeId: department.id,
        value: 'engineering',
      },
    });

    await createPolicy({
      name: 'editors-read-edit',
      subjectConditions: [
        { field: 'subject.roles', operator: 'contains', value: 'editor' },
      ],
      actionConditions: [
        { field: 'action', operator: 'in', value: ['read', 'edit'] },
      ],
    });
    await createPolicy({
      name: 'no-secret-documents',
      effect: 'DENY',
      resourceConditions: [
        {
          field: 'resource.attributes.classification',
          operator: 'equals',
          value: 'secret',
        },
      ],
    });
    await createPolicy({
      name: 'engineering-export',
      subjectConditions: [
        {
          field: 'subject.attributes.department',
          operator: 'equals',
          value: 'engineering',
        },
      ],
      actionConditions: [
        { field: 'action', operator: 'equals', value: 'export' },
      ],
    });

    const tokens = await passwordGrant(REALM, testClient).expect(200);
    userToken = tokens.body.access_token as string;
    refreshToken = tokens.body.refresh_token as string;
  }, 60_000);

  afterAll(async () => {
    for (const name of [REALM, OTHER]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    await ctx.cleanup();
  });

  describe('the decision API', () => {
    it('answers PERMIT with the deciding policy for a permitted action', async () => {
      const res = await decide({
        action: 'read',
        resource: { type: 'document', id: 'd1' },
      }).expect(200);
      expect(res.body).toEqual({
        decision: 'PERMIT',
        policies: [policyIds['editors-read-edit']],
      });
    });

    it('answers DENY when a DENY policy matches, whatever allows', async () => {
      const res = await decide({
        action: 'read',
        resource: {
          type: 'document',
          attributes: { classification: 'secret' },
        },
      }).expect(200);
      expect(res.body).toEqual({
        decision: 'DENY',
        policies: [policyIds['no-secret-documents']],
      });
    });

    it('answers NOT_APPLICABLE when no policy speaks about the request', async () => {
      const res = await decide({ action: 'delete' }).expect(200);
      expect(res.body).toEqual({ decision: 'NOT_APPLICABLE', policies: [] });
    });

    it("uses the user's own attributes, and answers a batch in order", async () => {
      const res = await decide({
        requests: [
          { action: 'export' },
          { action: 'edit', resource: { type: 'document' } },
          { action: 'delete' },
        ],
      }).expect(200);
      expect(
        res.body.results.map((r: { decision: string }) => r.decision),
      ).toEqual(['PERMIT', 'PERMIT', 'NOT_APPLICABLE']);
    });

    it('refuses a subject in the request: the caller cannot override it', async () => {
      const res = await decide({
        action: 'delete',
        subject: { roles: ['admin'] },
      });
      expect(res.status).toBe(400);
    });

    it('refuses a request with neither or both of action and requests', async () => {
      await decide({}).expect(400);
      await decide({ action: 'read', requests: [{ action: 'read' }] }).expect(
        400,
      );
    });

    it('requires client authentication', async () => {
      await api()
        .post(DECISION)
        .send({ subject_token: userToken, action: 'read' })
        .expect(401);
      await decide(
        { action: 'read' },
        { client_id: 'test-client', client_secret: 'wrong-secret' },
      ).expect(401);
    });

    it("refuses a token of another realm, and this realm's token in another", async () => {
      const other = await passwordGrant(OTHER, testClient).expect(200);
      const res = await api()
        .post(DECISION)
        .send({
          ...testClient,
          subject_token: other.body.access_token,
          action: 'read',
        })
        .expect(400);
      expect(res.body.error).toBe('invalid_token');

      await api()
        .post(`/realms/${OTHER}/authz/decision`)
        .send({ ...testClient, subject_token: userToken, action: 'read' })
        .expect(400);
    });

    it('refuses a token neither issued to the caller nor meant for it', async () => {
      const created = await admin(api().post(CLIENTS))
        .send({
          clientId: 'other-app',
          clientType: 'CONFIDENTIAL',
          grantTypes: ['client_credentials'],
        })
        .expect(201);
      const res = await decide(
        { action: 'read' },
        {
          client_id: 'other-app',
          client_secret: created.body.clientSecret as string,
        },
      ).expect(400);
      expect(res.body.error).toBe('invalid_token');
    });

    it('refuses a refresh token as the subject token', async () => {
      await api()
        .post(DECISION)
        .send({ ...testClient, subject_token: refreshToken, action: 'read' })
        .expect(400);
    });

    it('records the decision as a login event', async () => {
      await decide({ action: 'read', resource: { id: 'audited' } }).expect(200);
      const event = await ctx.prisma.loginEvent.findFirst({
        where: { realmId: seeded.realm.id, type: 'AUTHZ_DECISION' },
        orderBy: { createdAt: 'desc' },
      });
      expect(event).toMatchObject({
        userId: seeded.user.id,
        clientId: 'test-client',
      });
      expect(JSON.stringify(event?.details)).toContain('audited');
    });
  });

  describe('the admin decide endpoint', () => {
    it('decides for a stored user and shows the subject it built', async () => {
      const res = await admin(api().post(`${POLICIES}/decide`))
        .send({ user: 'testuser', action: 'export' })
        .expect(200);
      expect(res.body.decision).toBe('PERMIT');
      expect(res.body.subject.roles).toContain('editor');
      expect(res.body.subject.attributes).toEqual({
        department: 'engineering',
      });
    });

    it('answers 404 for a user of another realm', async () => {
      const other = await ctx.prisma.user.findFirst({
        where: { realm: { name: OTHER } },
      });
      await admin(api().post(`${POLICIES}/decide`))
        .send({ user: other?.id, action: 'read' })
        .expect(404);
    });
  });

  describe('policies at token issuance (policyEnforcementMode)', () => {
    const gated = { client_id: 'gated', client_secret: '' };

    beforeAll(async () => {
      const res = await admin(api().post(CLIENTS))
        .send({
          clientId: 'gated',
          clientType: 'CONFIDENTIAL',
          redirectUris: ['https://app.example.com/callback'],
          grantTypes: ['authorization_code', 'password', 'refresh_token'],
          policyEnforcementMode: 'ENFORCING',
        })
        .expect(201);
      gated.client_secret = res.body.clientSecret as string;
      expect(res.body.policyEnforcementMode).toBe('ENFORCING');
    });

    it('is off for existing clients: a client-scoped DENY does not touch them', async () => {
      const client = await ctx.prisma.client.findFirst({
        where: { realmId: seeded.realm.id, clientId: 'test-client' },
      });
      expect(client?.policyEnforcementMode).toBe('DISABLED');
    });

    it('refuses an unknown mode', async () => {
      await admin(api().put(`${CLIENTS}/gated`))
        .send({ policyEnforcementMode: 'STRICT' })
        .expect(400);
    });

    it('ENFORCING refuses tokens when no policy permits the user', async () => {
      const res = await passwordGrant(REALM, gated).expect(400);
      expect(res.body.error).toBe('access_denied');
      const event = await ctx.prisma.loginEvent.findFirst({
        where: { realmId: seeded.realm.id, type: 'AUTHZ_DENIED' },
      });
      expect(event).toMatchObject({ clientId: 'gated' });
    });

    let gatedRefresh: string;
    it('issues tokens once a policy permits the user for the client', async () => {
      await createPolicy({
        name: 'editors-use-gated',
        clientId: 'gated',
        subjectConditions: [
          { field: 'subject.roles', operator: 'contains', value: 'editor' },
        ],
        actionConditions: [
          { field: 'action', operator: 'equals', value: 'token' },
        ],
        resourceConditions: [
          { field: 'resource.id', operator: 'equals', value: 'gated' },
        ],
      });
      const res = await passwordGrant(REALM, gated).expect(200);
      gatedRefresh = res.body.refresh_token as string;
    });

    it('a denying policy refuses tokens, at the next refresh too', async () => {
      await createPolicy({
        name: 'block-testuser-on-gated',
        clientId: 'gated',
        effect: 'DENY',
        subjectConditions: [
          { field: 'subject.username', operator: 'equals', value: 'testuser' },
        ],
      });

      const password = await passwordGrant(REALM, gated).expect(400);
      expect(password.body.error).toBe('access_denied');
      const refreshed = await api()
        .post(TOKEN(REALM))
        .type('form')
        .send({
          ...gated,
          grant_type: 'refresh_token',
          refresh_token: gatedRefresh,
        })
        .expect(400);
      expect(refreshed.body.error).toBe('access_denied');

      // The policy is scoped to "gated": other clients are not affected.
      await passwordGrant(REALM, testClient).expect(200);
    });

    it('PERMISSIVE refuses only on DENY', async () => {
      await admin(api().put(`${CLIENTS}/gated`))
        .send({ policyEnforcementMode: 'PERMISSIVE' })
        .expect(200);
      await passwordGrant(REALM, gated).expect(400);

      await admin(
        api().delete(`${POLICIES}/${policyIds['block-testuser-on-gated']}`),
      ).expect(204);
      await admin(
        api().delete(`${POLICIES}/${policyIds['editors-use-gated']}`),
      ).expect(204);
      // Nothing applies any more: PERMISSIVE issues, ENFORCING would not.
      await passwordGrant(REALM, gated).expect(200);
    });

    it('is exported with the client', async () => {
      const res = await admin(
        api().get(`/admin/realms/${REALM}/export`),
      ).expect(200);
      const exported = (
        res.body.clients as Array<Record<string, unknown>>
      ).find((c) => c['clientId'] === 'gated');
      expect(exported?.['policyEnforcementMode']).toBe('PERMISSIVE');
    });
  });
});
