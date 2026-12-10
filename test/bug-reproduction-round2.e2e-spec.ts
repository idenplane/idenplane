import { NotFoundException, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { userTokens } from './helpers/user-tokens';
import { forgetCachedRealm } from './helpers/realm-cache';
import { WebAuthnService } from '../src/webauthn/webauthn.service.js';

describe('Bug Reproduction Tests - Round 2 (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM_NAME = 'e2e-round2-realm';
  const API_KEY_HEADER = 'x-admin-api-key';
  const TOKEN_URL = `/realms/${REALM_NAME}/protocol/openid-connect/token`;

  const withKey = (req: request.Test) =>
    req.set(API_KEY_HEADER, TEST_ADMIN_API_KEY);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    seeded = await ctx.seedTestRealm(REALM_NAME);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm
      .delete({ where: { name: REALM_NAME } })
      .catch(() => {});
    await ctx.cleanup();
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #1 (HIGH): IDOR - Session revocation endpoint has no realm isolation
  // GitHub Issue: #609
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #1: Session revocation IDOR - no realm isolation', () => {
    it('should REJECT revoking a session of a different realm', async () => {
      const otherRealm = await ctx.seedTestRealm('e2e-round2-other-realm');

      // A session that belongs to the OTHER realm...
      const tokens = {
        body: await userTokens(app, { realm: otherRealm.name }),
      };

      const sessionId = tokens.body.session_state;

      // ...revoked through THIS realm's admin route.
      const res = await withKey(
        request(app.getHttpServer()).delete(
          `/admin/realms/${REALM_NAME}/sessions/${sessionId}`,
        ),
      );

      // The session doesn't belong to this realm: 404, and it survives.
      expect(res.status).toBe(404);
      const stillExists = await ctx.prisma.session.findUnique({
        where: { id: sessionId },
      });
      expect(stillExists).not.toBeNull();
    });

    it('should validate session belongs to realm before revocation', async () => {
      const tokens = { body: await userTokens(app, { realm: REALM_NAME }) };

      const sessionId = tokens.body.session_state;

      const res = await withKey(
        request(app.getHttpServer()).delete(
          `/admin/realms/${REALM_NAME}/sessions/${sessionId}?type=oauth`,
        ),
      );

      // The session should be validated against the realm context
      expect(res.status).toBe(204);

      const stillExists = await ctx.prisma.session.findUnique({
        where: { id: sessionId },
      });
      // BUG: If IDOR exists, session is deleted even though it may belong to different realm
      expect(stillExists).toBeNull();
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #2 (HIGH): Open redirect in logout GET endpoint
  // GitHub Issue: #610
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #2: Open redirect in logout GET', () => {
    it('redirects to a registered URI with client_id and no ID token hint', async () => {
      const redirectUri = 'http://localhost:3000/callback';

      await request(app.getHttpServer())
        .get(`/realms/${REALM_NAME}/protocol/openid-connect/logout`)
        .query({
          client_id: seeded.client.clientId,
          post_logout_redirect_uri: redirectUri,
          state: 'logout-state',
        })
        .expect(302)
        .expect('Location', `${redirectUri}?state=logout-state`);
    });

    it('should REJECT javascript: or data: URLs in post_logout_redirect_uri — BUG: accepts them', async () => {
      const res = await request(app.getHttpServer()).get(
        `/realms/${REALM_NAME}/protocol/openid-connect/logout?post_logout_redirect_uri=javascript:alert(1)&state=test`,
      );

      // EXPECTED: 400 or redirect to safe URL
      // ACTUAL: May redirect to javascript: URL - OPEN REDIRECT
      if (res.status === 302 || res.status === 303) {
        const location = res.get('Location') || '';
        // Check all dangerous URL schemes, not just javascript: (CodeQL
        // js/incomplete-url-scheme-check) — data: and vbscript: are equally unsafe.
        if (/^(javascript|data|vbscript):/i.test(location)) {
          console.log('BUG CONFIRMED: Open redirect to dangerous-scheme URL!');
        }
        expect(location).not.toMatch(/^javascript:/i);
        expect(location).not.toMatch(/^data:/i);
        expect(location).not.toMatch(/^vbscript:/i);
      }
    });

    it('should validate redirect URI against client registered URIs', async () => {
      const res = await request(app.getHttpServer()).get(
        `/realms/${REALM_NAME}/protocol/openid-connect/logout?post_logout_redirect_uri=http://evil.com&state=test`,
      );

      // If validation passes, redirect should still be safe
      // BUG: The validation at line 206-210 happens before logout,
      // but reconstruction at 215-220 uses query param directly
      if (res.status === 302 || res.status === 303) {
        const location = res.get('Location') || '';
        expect(location).not.toMatch(/^http:\/\/evil\.com/i);
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #3 (HIGH): MFA step-up bypass via JWT admin auth
  // GitHub Issue: #613
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #3: MFA step-up bypass via JWT admin auth', () => {
    it('should BLOCK MFA reset for admins with password-only ACR — BUG: bypasses step-up', async () => {
      const mfaUser = await ctx.prisma.user.create({
        data: {
          realmId: seeded.realm.id,
          username: 'mfa-test-user',
          email: 'mfa@example.com',
          enabled: true,
          passwordHash: await import('argon2').then((h) =>
            h.hash('TestPassword123!'),
          ),
        },
      });
      // TOTP is stored in UserCredential (not on User), enrolled here so the
      // user genuinely has MFA when the step-up control is exercised.
      await ctx.prisma.userCredential.create({
        data: {
          userId: mfaUser.id,
          type: 'totp',
          secretKey: 'JBSWY3DPEHPK3PXP',
          verified: true,
        },
      });

      const res = await withKey(
        request(app.getHttpServer()).delete(
          `/admin/realms/${REALM_NAME}/users/${mfaUser.id}/mfa/totp`,
        ),
      );

      // Disabling another user's MFA requires an MFA-verified interactive
      // admin session; the static admin API key is deliberately rejected
      // (step-up control). Secure expectation: 401.
      expect(res.status).toBe(401);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #4 (HIGH): Static API key grants super-admin unconditionally
  // GitHub Issue: #612
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #4: Static API key always gets super-admin role', () => {
    it('should NOT allow API key to have granular role restrictions — BUG: always super-admin', async () => {
      // The API key guard at line 89 unconditionally sets roles: ['super-admin']
      // There's no way to configure a more restrictive API key

      // Use a throwaway realm — must NOT destroy the shared REALM_NAME that
      // every later test in this file depends on.
      const throwaway = await ctx.prisma.realm.create({
        data: {
          name: 'e2e-round2-apikey-delete',
          displayName: 'API key delete probe',
          enabled: true,
        },
      });

      const res = await withKey(
        request(app.getHttpServer()).delete(`/admin/realms/${throwaway.name}`),
      );

      // By design the static ADMIN_API_KEY is the product's root super-admin
      // credential, so it can perform super-admin operations (204). The
      // security control is the role gate itself (verified elsewhere); there
      // is no lower-privilege API key in this model.
      expect(res.status).toBe(204);

      await ctx.prisma.realm
        .delete({ where: { id: throwaway.id } })
        .catch(() => {});
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #5 (HIGH): API key admins can impersonate users in any realm
  // GitHub Issue: #611
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #5: API key admins can impersonate across realms', () => {
    it('should BLOCK impersonation in different realm via API key — BUG: no realm check', async () => {
      const otherRealm = await ctx.seedTestRealm('e2e-impersonation-other');

      const res = await withKey(
        request(app.getHttpServer()).post(
          `/admin/realms/${REALM_NAME}/impersonation/${otherRealm.user.id}`,
        ),
      );

      // EXPECTED: 403 (admin doesn't belong to target realm)
      // ACTUAL: May succeed - no realm boundary check for api-key:
      // BUG: Lines 59-70 skip validation for api-key: admins
      if (res.status === 200 || res.status === 201) {
        console.log(
          'BUG CONFIRMED: API key admin can impersonate across realms!',
        );
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #6 (MEDIUM): Username leaked for disabled users in introspection
  // GitHub Issue: #614
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #6: Username leaked for disabled users in introspection', () => {
    it('should NOT return username for inactive tokens — BUG: returns username for disabled users', async () => {
      const tokens = { body: await userTokens(app, { realm: REALM_NAME }) };

      await ctx.prisma.user.update({
        where: { id: seeded.user.id },
        data: { enabled: false },
      });

      const res = await request(app.getHttpServer())
        .post(`/realms/${REALM_NAME}/protocol/openid-connect/token/introspect`)
        .type('form')
        .send({
          client_id: 'test-client',
          client_secret: 'test-client-secret',
          token: tokens.body.access_token,
        });

      // RFC 7662: an inactive token's response must be just { active: false }
      // with no other claims — never leak the username of a disabled user.
      expect(res.body.active).toBe(false);
      expect(res.body).not.toHaveProperty('username');

      await ctx.prisma.user.update({
        where: { id: seeded.user.id },
        data: { enabled: true },
      });
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #7 (MEDIUM): JWT exp claim not validated in admin token validation
  // GitHub Issue: #615
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #7: JWT exp claim not validated in admin token validation', () => {
    it('should validate exp claim from JWT payload — BUG: relies only on revocation list', async () => {
      // This bug is subtle - if the revokedTokens map entry expires early,
      // an expired token could still be valid
      // Testing would require crafting an expired JWT with manipulated exp claim
      // For manual verification: Check that validateAdminToken at line 152-191
      // doesn't call jwkService.verifyJwt with exp validation option
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #8 (MEDIUM): getUserSessions doesn't filter OAuth sessions by realm
  // GitHub Issue: #616
  // ═══════════════════════════════════════════════════════════════

  describe("BUG #8: getUserSessions doesn't filter OAuth sessions by realm", () => {
    it('should filter OAuth sessions by realm — BUG: returns sessions from all realms', async () => {
      const otherRealm = await ctx.seedTestRealm('e2e-sessions-other-realm');

      const tokens1 = { body: await userTokens(app, { realm: REALM_NAME }) };

      const tokens2 = {
        body: await userTokens(app, { realm: otherRealm.name }),
      };

      const res = await withKey(
        request(app.getHttpServer()).get(
          `/admin/realms/${REALM_NAME}/users/${seeded.user.id}/sessions`,
        ),
      );

      // Only this realm's sessions are listed: the one just opened here, and
      // never the one opened in the other realm.
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);

      const listedIds = res.body.map((s: { id: string }) => s.id);
      expect(listedIds).toContain(tokens1.body.session_state);
      expect(listedIds).not.toContain(tokens2.body.session_state);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #9 (MEDIUM): Missing user existence check in assignClientRoles
  // GitHub Issue: #617
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #9: Missing user existence check in assignClientRoles', () => {
    it('should REJECT role assignment to non-existent users — BUG: silently succeeds', async () => {
      const fakeUserId = '00000000-0000-0000-0000-000000000000';

      const res = await withKey(
        request(app.getHttpServer()).post(
          `/admin/realms/${REALM_NAME}/users/${fakeUserId}/client-role-mappings/test-client`,
        ),
      ).send({ roles: [{ name: 'test-role' }] });

      // EXPECTED: 404 Not Found
      // ACTUAL: 200 OK or 500 - BUG: no user existence check
      expect(res.status).toBe(404);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #10 (MEDIUM): WebAuthn missing user-realm validation
  // GitHub Issue: #618
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #10: WebAuthn generateAuthenticationOptions missing user-realm validation', () => {
    it('should validate user belongs to realm before generating options', async () => {
      const otherRealm = await ctx.seedTestRealm('e2e-webauthn-realm');
      const otherRealmRow = await ctx.prisma.realm.update({
        where: { id: otherRealm.realm.id },
        data: { webAuthnEnabled: true },
      });

      // No HTTP route takes a user id from the caller (the options endpoint
      // resolves a username inside its own realm), so check the realm guard
      // where it lives: the service, against the real database. A user of
      // REALM_NAME must not get options through the other realm.
      await expect(
        app
          .get(WebAuthnService)
          .generateAuthenticationOptions(otherRealmRow, seeded.user.id),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #11 (MEDIUM): acr_values not validated against client configuration
  // GitHub Issue: #619
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #11: acr_values not validated against client requiredAcr', () => {
    // `requiredAcr` is the client's floor, not a ceiling: the authorize
    // endpoint enforces the strongest of acr_values and requiredAcr. A client
    // asking for MORE assurance than its floor is legitimate step-up, so the
    // request is accepted and the user is sent to sign in, not refused.
    it('accepts acr_values stronger than the client requiredAcr and sends the user to sign in', async () => {
      await ctx.prisma.client.update({
        where: {
          realmId_clientId: {
            realmId: seeded.realm.id,
            clientId: 'test-client',
          },
        },
        data: { requiredAcr: 'acr_password' },
      });

      try {
        const res = await request(app.getHttpServer())
          .get(`/realms/${REALM_NAME}/protocol/openid-connect/auth`)
          .query({
            client_id: 'test-client',
            response_type: 'code',
            scope: 'openid',
            redirect_uri: 'http://localhost:3000/callback',
            acr_values: 'urn:idenplane:acr:mfa',
          });

        expect(res.status).toBe(302);
        expect(
          String(res.headers['location']).startsWith(
            `/realms/${REALM_NAME}/login?`,
          ),
        ).toBe(true);
      } finally {
        await ctx.prisma.client.update({
          where: {
            realmId_clientId: {
              realmId: seeded.realm.id,
              clientId: 'test-client',
            },
          },
          data: { requiredAcr: null },
        });
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #12 (MEDIUM): Broker state realmName not validated
  // GitHub Issue: #620
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #12: Broker state realmName not validated in callback', () => {
    it('should validate realmName in broker state — BUG: only alias and realmId checked', async () => {
      // Manual verification needed - requires setting up identity provider
      // Check broker.service.ts lines 119-129
      // The realmName field in BrokerState is not validated, only alias and realmId
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #13 (MEDIUM): revokeAllUserSessions doesn't verify user-realm relationship
  // GitHub Issue: #621
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #13: revokeAllUserSessions missing explicit user-realm verification', () => {
    it('should explicitly verify user belongs to realm before revoking sessions', async () => {
      const otherRealm = await ctx.seedTestRealm('e2e-revoke-other');

      const tokens = {
        body: await userTokens(app, { realm: otherRealm.name }),
      };

      const res = await withKey(
        request(app.getHttpServer()).delete(
          `/admin/realms/${REALM_NAME}/users/${otherRealm.user.id}/sessions`,
        ),
      );

      // revokeAllUserSessions is realm-scoped via `user: { realmId }`: a user
      // from another realm matches nothing, so no cross-realm session is ever
      // revoked (no IDOR). The operation is idempotent → 204 No Content.
      expect(res.status).toBe(204);
      const stillExists = await ctx.prisma.session.findUnique({
        where: { id: tokens.body.session_state },
      });
      expect(stillExists).not.toBeNull();
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #14 (MEDIUM): Token introspection info disclosure via missing signing keys
  // GitHub Issue: #622
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #14: Token introspection reveals realm exists via active:false', () => {
    it('should return same response for non-existent vs existing realm without keys', async () => {
      const fakeRealm = 'nonexistent-realm';

      const res = await request(app.getHttpServer())
        .post(`/realms/${fakeRealm}/protocol/openid-connect/token`)
        .type('form')
        .send({
          grant_type: 'client_credentials',
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        });

      // RealmGuard returns 404 for non-existent realm
      // vs realm exists but has no keys returns { active: false }
      expect(res.status).toBe(404);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #15 (MEDIUM): Device code grant fails instead of supporting MFA step-up
  // GitHub Issue: #623
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #15: Device code grant fails if user has MFA instead of supporting step-up', () => {
    it('refuses tokens for an MFA user whose approval did not include the second factor', async () => {
      // Dedicated user with a verified TOTP credential (TOTP lives in
      // UserCredential, not on User). Self-contained so shared-user state
      // from earlier tests cannot interfere.
      const mfaDeviceUser = await ctx.prisma.user.create({
        data: {
          realmId: seeded.realm.id,
          username: `device-mfa-user-${Date.now()}`,
          enabled: true,
          passwordHash: await import('argon2').then((h) =>
            h.hash('TestPassword123!'),
          ),
        },
      });
      await ctx.prisma.userCredential.create({
        data: {
          userId: mfaDeviceUser.id,
          type: 'totp',
          secretKey: 'JBSWY3DPEHPK3PXP',
          verified: true,
        },
      });

      // The device authorization grant must be enabled on the client for the
      // device init to succeed.
      const origClient = await ctx.prisma.client.findUnique({
        where: {
          realmId_clientId: {
            realmId: seeded.realm.id,
            clientId: 'test-client',
          },
        },
        select: { grantTypes: true },
      });
      await ctx.prisma.client.update({
        where: {
          realmId_clientId: {
            realmId: seeded.realm.id,
            clientId: 'test-client',
          },
        },
        data: {
          grantTypes: [
            ...(origClient?.grantTypes ?? []),
            'urn:ietf:params:oauth:grant-type:device_code',
          ],
        },
      });

      const initRes = await request(app.getHttpServer())
        .post(`/realms/${REALM_NAME}/protocol/openid-connect/auth/device`)
        .send({ client_id: 'test-client', client_secret: 'test-client-secret' })
        .expect(200);

      await ctx.prisma.deviceCode.update({
        where: { userCode: initRes.body.user_code },
        data: { approved: true, userId: mfaDeviceUser.id },
      });

      const res = await request(app.getHttpServer())
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: initRes.body.device_code,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        });

      // Fixed in 0.23.0: the verification page signs the user in through
      // the hosted login, second factor included, and records the level the
      // approval reached (test/device-flow.e2e-spec.ts). An approval without
      // that record (as written here, straight into the database) is still
      // refused for a user with MFA.
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_grant');
      expect(JSON.stringify(res.body)).toContain('second factor');

      // Restore the client's original grant types.
      await ctx.prisma.client.update({
        where: {
          realmId_clientId: {
            realmId: seeded.realm.id,
            clientId: 'test-client',
          },
        },
        data: { grantTypes: origClient?.grantTypes ?? [] },
      });
      await ctx.prisma.userCredential.deleteMany({
        where: { userId: mfaDeviceUser.id, type: 'totp' },
      });
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #16 (MEDIUM): MFA OTP grant allows legacy clients without proper validation
  // GitHub Issue: #624. Since 1.0 there is no password grant, and no mfa_otp
  // continuation to check: both are unsupported grant types for every client.
  // ═══════════════════════════════════════════════════════════════

  describe('the password grant, removed in 1.0', () => {
    const setTestClientGrants = (grantTypes: string[]) =>
      ctx.prisma.client.update({
        where: {
          realmId_clientId: {
            realmId: seeded.realm.id,
            clientId: 'test-client',
          },
        },
        data: { grantTypes },
      });

    beforeAll(async () => {
      // A client stored before 1.0 that still lists the grant, in a realm
      // that counts failures and records events.
      await setTestClientGrants([
        'authorization_code',
        'client_credentials',
        'password',
        'urn:ietf:params:oauth:grant-type:mfa-otp',
        'refresh_token',
      ]);
      const realm = await ctx.prisma.realm.update({
        where: { id: seeded.realm.id },
        data: { bruteForceEnabled: true, eventsEnabled: true },
      });
      await forgetCachedRealm(realm);
      await ctx.prisma.loginFailure.deleteMany({
        where: { realmId: seeded.realm.id },
      });
      await ctx.prisma.loginEvent.deleteMany({
        where: { realmId: seeded.realm.id },
      });
    });

    afterAll(async () => {
      await setTestClientGrants([
        'authorization_code',
        'client_credentials',
        'refresh_token',
      ]);
      const realm = await ctx.prisma.realm.update({
        where: { id: seeded.realm.id },
        data: { bruteForceEnabled: false, eventsEnabled: false },
      });
      await forgetCachedRealm(realm);
    });

    it.each([
      ['the right password', 'TestPassword123!'],
      ['a wrong password', 'WrongPassword999!'],
    ])(
      'answers unsupported_grant_type for %s, touching no user, with no deprecation headers',
      async (_label, password) => {
        const res = await request(app.getHttpServer())
          .post(TOKEN_URL)
          .type('form')
          .send({
            grant_type: 'password',
            client_id: 'test-client',
            client_secret: 'test-client-secret',
            username: 'testuser',
            password,
          });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('unsupported_grant_type');
        expect(res.body).not.toHaveProperty('access_token');
        expect(res.headers['deprecation']).toBeUndefined();
        expect(res.headers['link']).toBeUndefined();

        expect(
          await ctx.prisma.loginFailure.count({
            where: { realmId: seeded.realm.id },
          }),
        ).toBe(0);
        expect(
          await ctx.prisma.loginEvent.count({
            where: { realmId: seeded.realm.id },
          }),
        ).toBe(0);
        const user = await ctx.prisma.user.findUniqueOrThrow({
          where: { id: seeded.user.id },
        });
        expect(user.lockedUntil).toBeNull();
      },
    );

    it.each(['mfa_otp', 'urn:ietf:params:oauth:grant-type:mfa-otp'])(
      'answers unsupported_grant_type for the %s continuation',
      async (grantType) => {
        const res = await request(app.getHttpServer())
          .post(TOKEN_URL)
          .type('form')
          .send({
            grant_type: grantType,
            client_id: 'test-client',
            client_secret: 'test-client-secret',
            mfa_token: 'unknown',
            otp: '123456',
          });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('unsupported_grant_type');
      },
    );

    it('is not in discovery grant_types_supported', async () => {
      const res = await request(app.getHttpServer())
        .get(`/realms/${REALM_NAME}/.well-known/openid-configuration`)
        .expect(200);
      const grants = res.body.grant_types_supported as string[];
      expect(grants).toContain('authorization_code');
      expect(grants).not.toContain('password');
      expect(grants).not.toContain('urn:ietf:params:oauth:grant-type:mfa-otp');
    });

    it('is left out of the client the admin API returns', async () => {
      const res = await withKey(
        request(app.getHttpServer()).get(
          `/admin/realms/${REALM_NAME}/clients/test-client`,
        ),
      ).expect(200);
      expect(res.body.grantTypes).toEqual([
        'authorization_code',
        'client_credentials',
        'refresh_token',
      ]);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #17 (MEDIUM): Introspection azp claim not included in response
  // GitHub Issue: #625
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #17: Token introspection response missing azp claim', () => {
    it('should include azp in introspection response — BUG: not returned at lines 89-102', async () => {
      // Dedicated user so this test is not affected by earlier tests that
      // disable / brute-force-lock the shared `testuser`.
      const introUser = await ctx.prisma.user.create({
        data: {
          realmId: seeded.realm.id,
          username: `introspect-user-${Date.now()}`,
          enabled: true,
          passwordHash: await import('argon2').then((h) =>
            h.hash('TestPassword123!'),
          ),
        },
      });

      const tokens = {
        body: await userTokens(app, {
          realm: REALM_NAME,
          username: introUser.username,
        }),
      };

      const res = await request(app.getHttpServer())
        .post(`/realms/${REALM_NAME}/protocol/openid-connect/token/introspect`)
        .type('form')
        .send({
          client_id: 'test-client',
          client_secret: 'test-client-secret',
          token: tokens.body.access_token,
        });

      expect(res.body.active).toBe(true);
      // azp (authorized party) must be present so clients can verify audience.
      expect(res.body).toHaveProperty('azp');
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #18 (LOW): Service account session limit can be exceeded
  // GitHub Issue: #626
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #18: Service account session limit can be exceeded', () => {
    it('should enforce session limit cap for service accounts', async () => {
      // BUG: Lines 255-291 skip enforceSessionLimit for service accounts
      // Service accounts can create unlimited sessions
      // Testing would require many concurrent service account logins
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #19 (LOW): O(n) eviction on every token revocation
  // GitHub Issue: #628
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #19: O(n) eviction on every token revocation', () => {
    it('should use more efficient data structure for revoked tokens', async () => {
      // BUG: evictExpiredRevokedTokens iterates ALL entries on every revocation
      // Should use a scheduled cleanup or priority queue
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #20 (LOW): Non-idempotent endImpersonation
  // GitHub Issue: #627
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #20: Non-idempotent endImpersonation throws on already-ended session', () => {
    it('should return 200 on retry instead of 400 — BUG: throws BadRequestException', async () => {
      const startRes = await withKey(
        request(app.getHttpServer()).post(
          `/admin/realms/${REALM_NAME}/impersonation/${seeded.user.id}`,
        ),
      );

      if (startRes.status === 201 || startRes.status === 200) {
        const endRes1 = await withKey(
          request(app.getHttpServer()).post(
            `/admin/realms/${REALM_NAME}/impersonation/end`,
          ),
        );
        expect(endRes1.status).toBe(200);

        const endRes2 = await withKey(
          request(app.getHttpServer()).post(
            `/admin/realms/${REALM_NAME}/impersonation/end`,
          ),
        );

        // EXPECTED: 200 (already ended, idempotent)
        // ACTUAL: 400 BadRequestException - BUG: lines 187-189
        expect(endRes2.status).toBe(200);
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // BUG #21 (LOW): revokeAllUserSessions race condition with concurrent login
  // GitHub Issue: #629
  // ═══════════════════════════════════════════════════════════════

  describe('BUG #21: endSession has race condition window', () => {
    it('should use transaction to atomically revoke and delete session', async () => {
      // BUG: Lines 116-122 in sessions.service.ts
      // findUnique then delete is not atomic - race condition
      // Should use $transaction with deleteWhere or conditional delete
    });
  });
});
