import { expect, test, type Page } from '@playwright/test';
import { admin, authRequest, freshCode, html, install, password, totp, type AuthRequest, type Theme } from './fixtures';
import {
  begin, browserFetch, button, callback, clientAuth, createUser, discovery,
  enterPassword, exchange, field, identity, link, mailLink, signInRequest, themed,
} from './hosted';

function realmForTest() {
  const setup = install();
  const theme = test.info().project.name as Theme;
  return { ...setup.realms[theme], theme, redirect: `${setup.origin}/callback`, origin: setup.origin };
}

type Screen = 'sign-in' | 'registration' | 'verification' | 'MFA challenge' | 'TOTP enrolment' | 'consent' | 'forgot password' | 'reset password';
type Visit = (screen: Screen) => Promise<void>;

const actions: Record<Screen, [english: string, arabic: string]> = {
  'sign-in': ['Sign In', 'تسجيل الدخول'],
  registration: ['Create Account', 'إنشاء حساب'],
  verification: ['Confirm my email', 'تأكيد بريدي الإلكتروني'],
  'MFA challenge': ['Verify', 'تحقق'],
  'TOTP enrolment': ['Verify & Activate', 'تحقق وتفعيل'],
  consent: ['Allow', 'سماح'],
  'forgot password': ['Send Reset Link', 'إرسال رابط إعادة التعيين'],
  'reset password': ['Reset Password', 'إعادة تعيين كلمة المرور'],
};

function hostedVisit(page: Page, theme: Theme, language: boolean): Visit {
  return async (screen) => {
    await test.step(`${language ? 'Switch language on' : 'Reload'} ${screen}`, async () => {
      const area = screen === 'TOTP enrolment' ? 'account' : 'login';
      const [english, arabic] = actions[screen];
      const originalUrl = new URL(page.url());
      const checkLocation = () => expect(page, `The visitor stays on ${screen} with its original request parameters`)
        .toHaveURL((url) => url.pathname === originalUrl.pathname && [...originalUrl.searchParams]
          .every(([key, value]) => key === 'lang' || url.searchParams.get(key) === value));
      const requestFields = page.locator(
        'input[type="hidden"]:is([name="client_id"], [name="redirect_uri"], [name="state"], ' +
          '[name="nonce"], [name="code_challenge"], [name="auth_req_id"], [name="token"])',
      );
      const formValues = () => requestFields.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
      const originalValues = await formValues();
      const checkForm = async () => {
        await checkLocation();
        expect(await formValues(), `The ${screen} form retains the values that tie it to the visitor’s request`)
          .toEqual(originalValues);
      };
      await expect(button(page, english), `The visitor sees the ${screen} action before navigating`).toBeVisible();
      if (language) {
        for (const [menu, option, code, direction, action] of [
          ['Language', 'العربية', 'ar', 'rtl', arabic],
          ['اللغة', 'English', 'en', 'ltr', english],
        ]) {
          const [response] = await Promise.all([
            page.waitForResponse((res) => {
              const target = new URL(res.url());
              return res.request().isNavigationRequest() && target.pathname === originalUrl.pathname
                && target.searchParams.get('lang') === code;
            }),
            page.getByRole('combobox', { name: menu, exact: true }).selectOption({ label: option }),
          ]);
          html(response, screen);
          await expect(page.locator('html'), `The ${screen} document declares the selected language`).toHaveAttribute('lang', code);
          await expect(page.locator('html'), `The visitor sees the ${screen} document in the selected reading direction`).toHaveAttribute('dir', direction);
          await themed(page, theme, screen, area);
          await expect(button(page, action), `The visitor sees the translated action on ${screen}`).toBeVisible();
          await checkForm();
        }
      } else {
        html(await page.reload(), screen);
        await themed(page, theme, screen, area);
        await expect(button(page, english), `The visitor can still continue from ${screen}`).toBeVisible();
        await checkForm();
      }
    });
  };
}

async function registration(page: Page, flow: AuthRequest, visit?: Visit) {
  const user = identity(flow.realm);
  await begin(page, flow);
  await visit?.('sign-in');
  await link(page, "Don't have an account? Register").click();
  await visit?.('registration');
  await field(page, 'Username').fill(user.username);
  await field(page, 'Email').fill(user.email);
  await field(page, 'First Name').fill('Walkthrough');
  await field(page, 'Last Name').fill('Visitor');
  await field(page, 'Password').fill(password);
  await field(page, 'Confirm Password').fill(password);
  await button(page, 'Create Account').click();

  const verify = await mailLink(page, user.email, `/realms/${flow.realm}/verify-email`);
  html(await page.goto(verify), 'email verification');
  if (await button(page, 'Confirm my email').isVisible()) {
    await visit?.('verification');
    await button(page, 'Confirm my email').click();
  }
  if (new URL(page.url()).pathname === `/realms/${flow.realm}/verify-email`) {
    await link(page, 'Sign In').click();
  }
  if (new URL(page.url()).pathname === `/realms/${flow.realm}/login`) {
    await signInRequest(page, flow);
    await enterPassword(page, user.username);
  }
  await callback(page, flow);
}

async function enrolAndChallenge(page: Page, visit?: Visit, tryWrongCode = false) {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  const flow = authRequest(realm.name, realm.mfaClient, realm.redirect);
  await begin(page, flow);
  await enterPassword(page, user.username);
  await expect(page, 'The first sign-in takes the visitor to authenticator enrolment').toHaveURL(/\/account\/totp-setup(?:\?|$)/);
  const codeLabel = 'Enter the 6-digit code to verify';
  const activate = button(page, 'Verify & Activate');
  const secret = page.locator('.auth-card code');
  await expect(secret, 'The authenticator setup shows a manual setup key').toHaveText(/^[A-Z2-7]+$/);
  const original = (await secret.innerText()).trim();
  const otp = totp(original);
  if (tryWrongCode) {
    const now = Date.now();
    const validCodes = [-30_000, 0, 30_000, 60_000].map((offset) => otp.generate({ timestamp: now + offset }));
    let wrong = 0;
    while (validCodes.includes(String(wrong).padStart(6, '0'))) wrong++;
    await field(page, codeLabel).fill(String(wrong).padStart(6, '0'));
    await activate.click();
    await expect(page.getByText('Invalid code. Please try again.', { exact: true }),
      'The visitor sees an error after entering a wrong authenticator code').toBeVisible();
    await expect(secret, 'The manual setup key is the same after the wrong code').toHaveText(original);
  }
  await visit?.('TOTP enrolment');
  await expect(secret, 'The manual setup key is the same after navigating back to enrolment').toHaveText(original);
  const enrolmentCode = await freshCode(otp);
  await field(page, codeLabel).fill(enrolmentCode);
  await activate.click();
  await button(page, 'Done').click();
  await callback(page, flow);

  const next = authRequest(realm.name, realm.mfaClient, realm.redirect);
  await begin(page, next);
  await enterPassword(page, user.username);
  await expect(page, 'The next sign-in asks for an authenticator code').toHaveURL(/\/totp(?:\?|$)/);
  await visit?.('MFA challenge');
  // The code that confirmed enrolment cannot be used again at sign-in.
  await field(page, 'Authentication Code').fill(await freshCode(otp, enrolmentCode));
  await button(page, 'Verify').click();
  await callback(page, next);
}

async function consent(page: Page, visit: Visit) {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  const flow = authRequest(realm.name, realm.publicClient, realm.redirect);
  await begin(page, flow);
  await enterPassword(page, user.username);
  await expect(page, 'The visitor sees a consent prompt for the application').toHaveURL(/\/consent\?req=/);
  await visit('consent');
  await button(page, 'Allow').click();
  const code = await callback(page, flow);
  const metadata = await discovery(page, realm.name);
  await exchange(page, metadata.token_endpoint, realm.publicClient, flow, code);

  const next = authRequest(realm.name, realm.publicClient, realm.redirect);
  await begin(page, next);
  await enterPassword(page, user.username);
  await callback(page, next);
}

async function resetPassword(page: Page, visit?: Visit, checkOldPassword = false) {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  const flow = authRequest(realm.name, realm.confidential, realm.redirect);
  await begin(page, flow);
  await link(page, 'Forgot password?').click();
  await visit?.('forgot password');
  await link(page, 'Back to Sign In').click();
  await signInRequest(page, flow);
  await link(page, 'Forgot password?').click();
  await field(page, 'Email Address').fill(user.email);
  await button(page, 'Send Reset Link').click();
  const reset = await mailLink(page, user.email, `/realms/${realm.name}/reset-password`);
  html(await page.goto(reset), 'reset password');
  await visit?.('reset password');
  const newPassword = 'New-dummy-Walkthrough-73!';
  await field(page, 'New Password').fill(newPassword);
  await field(page, 'Confirm Password').fill(newPassword);
  await button(page, 'Reset Password').click();
  await signInRequest(page, flow);
  await expect(page.getByText('Your password has been reset. You can now sign in.', { exact: true }),
    'The visitor sees confirmation that their password was reset').toBeVisible();
  if (checkOldPassword) {
    await enterPassword(page, user.username);
    await expect(page.getByText('Invalid credentials', { exact: true }),
      'The visitor sees their old password rejected').toBeVisible();
    await signInRequest(page, flow);
  }
  await enterPassword(page, user.username, newPassword);
  await callback(page, flow);
}

test('1. Sign up and finish the original sign-in from the verification email', async ({ page }) => {
  const realm = realmForTest();
  await registration(page, authRequest(realm.name, realm.confidential, realm.redirect));
});

test('2. Exchange the password sign-in code and read UserInfo', async ({ page }) => {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  const flow = authRequest(realm.name, realm.confidential, realm.redirect);
  await begin(page, flow);
  await enterPassword(page, user.username);
  const code = await callback(page, flow);
  const metadata = await discovery(page, realm.name);
  const tokens = await exchange(page, metadata.token_endpoint, realm.confidential, flow, code);
  const result = await browserFetch(page, metadata.userinfo_endpoint, undefined, tokens.access_token);
  expect(result.status, 'The application gets a successful UserInfo response').toBe(200);
  expect(result.body, 'UserInfo identifies the signed-in visitor').toMatchObject({
    sub: expect.any(String), preferred_username: user.username, email: user.email,
  });
});

test('3. Reload each hosted screen and complete the original authorization', async ({ page }) => {
  const realm = realmForTest();
  const visit = hostedVisit(page, realm.theme, false);
  await registration(page, authRequest(realm.name, realm.confidential, realm.redirect), visit);
  await enrolAndChallenge(page, visit);
  await consent(page, visit);
  await resetPassword(page, visit);
});

test('4. Opening sign-in in tab B leaves tab A usable', async ({ page, context }) => {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  const flow = authRequest(realm.name, realm.confidential, realm.redirect);
  await begin(page, flow);
  const other = await context.newPage();
  await begin(other, authRequest(realm.name, realm.confidential, realm.redirect));
  await page.bringToFront();
  await enterPassword(page, user.username);
  await callback(page, flow);
});

test('5. Back after a rejected and an accepted password shows themed HTML', async ({ page }) => {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  const flow = authRequest(realm.name, realm.confidential, realm.redirect);
  await begin(page, flow);
  await enterPassword(page, user.username, 'wrong-dummy');
  await expect(page.getByText('Invalid credentials', { exact: true }), 'The visitor sees the invalid password message').toBeVisible();
  await themed(page, realm.theme, 'rejected sign-in');
  // A history traversal may restore a document from the browser cache.
  const rejected = await page.goBack();
  if (rejected) html(rejected, 'sign-in after going back from a rejection');
  await themed(page, realm.theme, 'sign-in after going back from a rejection');
  await signInRequest(page, flow);
  await enterPassword(page, user.username);
  await callback(page, flow);
  const accepted = await page.goBack();
  if (accepted) html(accepted, 'sign-in after going back from the application');
  await themed(page, realm.theme, 'sign-in after going back from the application');
  await signInRequest(page, flow);
});

test('6. Switch each hosted screen to Arabic and back while keeping the request', async ({ page }) => {
  const realm = realmForTest();
  const visit = hostedVisit(page, realm.theme, true);
  await registration(page, authRequest(realm.name, realm.confidential, realm.redirect), visit);
  await enrolAndChallenge(page, visit);
  await consent(page, visit);
  await resetPassword(page, visit);
});

test('7. An invalid code and a reload keep the TOTP setup key', async ({ page }) => {
  const realm = realmForTest();
  await enrolAndChallenge(page, hostedVisit(page, realm.theme, false), true);
});

test('8. Consent survives a reload and is remembered for the next sign-in', async ({ page }) => {
  const realm = realmForTest();
  await consent(page, hostedVisit(page, realm.theme, false));
});

test('9. Reset email and Back to Sign In preserve authorization and the old password stops working', async ({ page }) => {
  await resetPassword(page, undefined, true);
});

test('10. Logout with an unexpired and an expired ID token returns to the app', async ({ page }) => {
  test.setTimeout(100_000);
  const realm = realmForTest();
  const path = `/admin/realms/${realm.name}`;
  // ID tokens use the access token lifetime. The API accepts at least 60s.
  const original = await admin<{ accessTokenLifespan: number }>(page.request, 'PATCH', path, {});
  await admin(page.request, 'PATCH', path, { accessTokenLifespan: 60 });
  try {
    const user = await createUser(page, realm.name);
    const metadata = await discovery(page, realm.name);
    async function signIn() {
      const flow = authRequest(realm.name, realm.confidential, realm.redirect);
      await begin(page, flow);
      await enterPassword(page, user.username);
      const code = await callback(page, flow);
      await discovery(page, realm.name);
      return (await exchange(page, metadata.token_endpoint, realm.confidential, flow, code)).id_token;
    }
    for (const expired of [false, true]) {
      const hint = await signIn();
      const { exp } = JSON.parse(Buffer.from(hint.split('.')[1], 'base64url').toString()) as { exp: number };
      expect(exp, 'The application receives an ID token with an expiry').toBeGreaterThan(Math.floor(Date.now() / 1000));
      if (expired) {
        await expect.poll(() => Math.floor(Date.now() / 1000), {
          timeout: 65_000, intervals: [500, 1000],
          message: 'The application now holds a genuinely expired ID token',
        }).toBeGreaterThan(exp);
      }
      const target = `${realm.origin}/signed-out`;
      const state = expired ? 'after-expiry' : 'before-expiry';
      const logout = new URL(metadata.end_session_endpoint);
      logout.search = new URLSearchParams({ id_token_hint: hint, post_logout_redirect_uri: target, state }).toString();
      await page.goto(logout.toString());
      await expect(page, `The visitor returns to the application after logout ${state}`).toHaveURL(`${target}?state=${state}`);
    }
  } finally {
    await admin(page.request, 'PATCH', path, { accessTokenLifespan: original.accessTokenLifespan });
  }
});

test('11. Password sign-in returns codes via form_post and fragment', async ({ page }) => {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  for (const mode of ['form_post', 'fragment']) {
    await test.step(mode, async () => {
      const flow = authRequest(realm.name, realm.confidential, realm.redirect, mode);
      await begin(page, flow);
      await enterPassword(page, user.username);
      const code = await callback(page, flow, mode);
      const metadata = await discovery(page, realm.name);
      await exchange(page, metadata.token_endpoint, realm.confidential, flow, code);
    });
  }
});

test('12. A rotated token can be retried inside the grace window until explicit revocation', async ({ page }) => {
  const realm = realmForTest();
  const user = await createUser(page, realm.name);
  const flow = authRequest(realm.name, realm.confidential, realm.redirect);
  await begin(page, flow);
  await enterPassword(page, user.username);
  const code = await callback(page, flow);
  const metadata = await discovery(page, realm.name);
  const initial = await exchange(page, metadata.token_endpoint, realm.confidential, flow, code);
  const auth = clientAuth(realm.confidential);
  const refresh = (token: string) => browserFetch(page, metadata.token_endpoint, {
    ...auth, grant_type: 'refresh_token', refresh_token: token,
  });
  const rotationStarted = Date.now();
  const rotated = await refresh(initial.refresh_token);
  expect(rotated.status, 'The application can rotate its refresh token').toBe(200);
  expect(rotated.body.refresh_token, 'The application receives a new refresh token').toEqual(expect.any(String));
  expect(rotated.body.refresh_token, 'The new refresh token differs from the one the application submitted').not.toBe(initial.refresh_token);
  const retry = await refresh(initial.refresh_token);
  expect(retry.status, 'The application can immediately retry the original refresh token').toBe(200);
  expect(retry.body, 'The grace-window retry returns usable token fields').toMatchObject({
    access_token: expect.any(String), refresh_token: expect.any(String),
  });
  const revoke = await browserFetch(page, metadata.revocation_endpoint, {
    ...auth, token: rotated.body.refresh_token, token_type_hint: 'refresh_token',
  });
  expect(revoke.status, 'The application receives confirmation of refresh-token revocation').toBe(200);
  const refused = await refresh(initial.refresh_token);
  expect(Date.now() - rotationStarted, 'The application submits all the retry and revocation requests within the ten-second grace window')
    .toBeLessThan(10_000);
  expect(refused.status, 'The application’s attempt with the revoked refresh-token family is rejected').toBe(400);
  expect(refused.body, 'The application receives the invalid-grant response').toMatchObject({ error: 'invalid_grant' });
});
