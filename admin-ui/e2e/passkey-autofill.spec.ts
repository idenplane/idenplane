import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';

// Requires a live backend on :3000 and its ADMIN_API_KEY (as in CI).
// Passkey autofill (WebAuthn conditional mediation) on the hosted login page,
// with Chrome's virtual authenticator (DevTools WebAuthn domain). A realm's
// default relying party is `localhost` with the backend's own origin, so the
// hosted pages are opened on the backend directly, not through the console's
// dev server.

for (const theme of ['idenplane', 'midnight']) {
  test(`${theme} theme: a passkey offered in the username autofill signs in`, async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const base = process.env.E2E_BACKEND_URL ?? 'http://localhost:3000';
    const key = process.env.ADMIN_API_KEY;
    if (!key)
      throw new Error('Set ADMIN_API_KEY for the disposable E2E backend');
    const headers = { 'x-admin-api-key': key };
    const realm = `passkey-autofill-${theme}-${randomUUID().slice(0, 8)}`;
    const password = 'Disposable-Browser-Test-2026!'; // dummy test password
    let created = false;

    try {
      expect(
        (
          await request.post(`${base}/admin/realms`, {
            headers,
            data: { name: realm },
          })
        ).ok(),
      ).toBeTruthy();
      created = true;
      expect(
        (
          await request.patch(`${base}/admin/realms/${realm}`, {
            headers,
            data: { webAuthnEnabled: true, loginTheme: theme },
          })
        ).ok(),
      ).toBeTruthy();
      expect(
        (
          await request.post(`${base}/admin/realms/${realm}/users`, {
            headers,
            data: {
              username: 'passkey-user',
              email: 'passkey@example.invalid',
              password,
              enabled: true,
            },
          })
        ).ok(),
      ).toBeTruthy();

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('WebAuthn.enable', { enableUI: false });
      const { authenticatorId } = await cdp.send(
        'WebAuthn.addVirtualAuthenticator',
        {
          options: {
            protocol: 'ctap2',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        },
      );

      // Sign in with the password and add a passkey on the account page.
      await page.goto(`${base}/realms/${realm}/login`);
      await expect(page.locator('#username')).toHaveAttribute(
        'autocomplete',
        'username webauthn',
      );
      await page.locator('#username').fill('passkey-user');
      await page.locator('#password').fill(password);
      await Promise.all([
        page.waitForURL((url) => url.pathname === `/realms/${realm}/account`),
        page.locator('form.auth-form button[type="submit"]').click(),
      ]);
      await page.locator('#register-passkey-btn').click();
      const registered = page.waitForResponse((res) =>
        res.url().endsWith('/webauthn/register/verify'),
      );
      await page.locator('#confirm-register-passkey-btn').click();
      expect((await registered).status()).toBe(200);
      const { credentials } = await cdp.send('WebAuthn.getCredentials', {
        authenticatorId,
      });
      expect(credentials).toHaveLength(1);
      // A discoverable credential: it can be offered without a username.
      expect(credentials[0].isResidentCredential).toBe(true);

      // Signed out, the login page asks for passkeys on load, with no
      // username; the virtual authenticator answers the conditional request
      // as a user picking the passkey from the autofill list would.
      await page.context().clearCookies();
      const options = page.waitForRequest((req) =>
        req.url().endsWith(`/realms/${realm}/webauthn/authenticate/options`),
      );
      const verified = page.waitForResponse((res) =>
        res.url().endsWith(`/realms/${realm}/webauthn/authenticate/verify`),
      );
      await page.goto(`${base}/realms/${realm}/login`);
      expect(
        await page.evaluate(() =>
          PublicKeyCredential.isConditionalMediationAvailable(),
        ),
      ).toBe(true);
      expect((await options).postDataJSON()).toEqual({});
      expect((await verified).status()).toBe(200);
      await page.waitForURL(
        (url) => url.pathname === `/realms/${realm}/account`,
      );

      const after = await cdp.send('WebAuthn.getCredentials', {
        authenticatorId,
      });
      expect(after.credentials[0].signCount).toBeGreaterThan(
        credentials[0].signCount,
      );
    } finally {
      if (created)
        expect(
          (
            await request.delete(`${base}/admin/realms/${realm}`, { headers })
          ).ok(),
        ).toBeTruthy();
    }
  });
}
