import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { userTokens } from './helpers/user-tokens';

describe('MFA (TOTP) flows (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM_NAME = 'e2e-mfa-realm';
  const API_KEY_HEADER = 'x-admin-api-key';

  /** Helper: perform an admin request with the API key set. */
  const adminRequest = () => request(app.getHttpServer());
  const withKey = (req: request.Test) =>
    req.set(API_KEY_HEADER, TEST_ADMIN_API_KEY);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    seeded = await ctx.seedTestRealm(REALM_NAME);
  });

  afterAll(async () => {
    // Clean up the seeded realm
    await ctx.prisma.realm
      .delete({ where: { name: REALM_NAME } })
      .catch(() => {});
    await ctx.cleanup();
  });

  // ─── MFA STATUS CHECK ──────────────────────────────────────

  describe('MFA status (initially disabled)', () => {
    it('GET /admin/realms/:name/users/:userId/mfa/status — should report MFA as disabled', async () => {
      const res = await withKey(
        adminRequest().get(
          `/admin/realms/${REALM_NAME}/users/${seeded.user.id}/mfa/status`,
        ),
      ).expect(200);

      expect(res.body).toHaveProperty('enabled', false);
    });
  });

  // ─── SIGN-IN WITHOUT MFA ────────────────────────────────────

  describe('Sign-in without MFA', () => {
    it('signs in on the login page and gets tokens with valid credentials', async () => {
      const tokens = await userTokens(app, { realm: REALM_NAME });

      expect(tokens).toHaveProperty('access_token');
      expect(tokens).toHaveProperty('refresh_token');
      expect(tokens).toHaveProperty('token_type', 'Bearer');
      expect(tokens).toHaveProperty('expires_in');
    });

    it('refuses a wrong password', async () => {
      await expect(
        userTokens(app, { realm: REALM_NAME, password: 'WrongPassword!' }),
      ).rejects.toThrow(/sign-in did not reach/);
    });
  });

  // ─── RESET / DISABLE MFA ──────────────────────────────────

  describe('Reset/disable MFA', () => {
    // Resetting another user's MFA is a sensitive account-recovery operation.
    // It deliberately requires an MFA-verified interactive admin session
    // (step-up) and forbids static admin API keys (see issue #613 / the
    // BUG #3 regression test). The E2E harness only has the API key, so the
    // correct, secure expectation here is a 401 rejection.
    it('DELETE /admin/realms/:name/users/:userId/mfa — should reject API-key auth (MFA step-up required)', async () => {
      await withKey(
        adminRequest().delete(
          `/admin/realms/${REALM_NAME}/users/${seeded.user.id}/mfa`,
        ),
      ).expect(401);
    });
  });

  // ─── MFA STATUS AFTER DISABLE ─────────────────────────────

  describe('MFA status after disable', () => {
    it('GET /admin/realms/:name/users/:userId/mfa/status — should still report MFA as disabled', async () => {
      const res = await withKey(
        adminRequest().get(
          `/admin/realms/${REALM_NAME}/users/${seeded.user.id}/mfa/status`,
        ),
      ).expect(200);

      expect(res.body).toHaveProperty('enabled', false);
    });
  });

  // ─── SIGN-IN STILL WORKS AFTER MFA DISABLE ─────────────────

  describe('Sign-in still works after MFA disable', () => {
    it('still gets tokens after the MFA reset', async () => {
      const tokens = await userTokens(app, { realm: REALM_NAME });

      expect(tokens).toHaveProperty('access_token');
      expect(tokens).toHaveProperty('token_type', 'Bearer');
    });
  });
});
