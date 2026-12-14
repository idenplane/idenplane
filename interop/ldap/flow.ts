import { expect, test, type Browser, type Page } from '@playwright/test';
import { enterPassword } from '../../walkthrough/sign-in';
import { groupName, idenplaneOrigin, realm, user } from '../apps.mjs';
import { expectPasswordPage } from '../flow';
import { beginRelyingParty, signInToRelyingParty } from '../rp/flow';
import { rotatedPassword } from './setup.mjs';

type App = Parameters<typeof beginRelyingParty>[1];

async function freshBrowser(browser: Browser, visit: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ locale: 'en-US' });
  try {
    await visit(await context.newPage());
  } finally {
    await context.close();
  }
}

export async function directorySignIn(
  browser: Browser, app: App, changePassword: () => void, disable: () => void,
) {
  const accepted = (password: string) => freshBrowser(browser, async (page) => {
    const claims = await signInToRelyingParty(page, app, user.username, password);
    expect(claims, 'The relying party shows the directory user’s email, names and group').toMatchObject({
      email: user.email,
      given_name: user.firstName,
      family_name: user.lastName,
      groups: [groupName],
    });
  });
  const refused = (password: string) => freshBrowser(browser, async (page) => {
    await beginRelyingParty(page, app);
    const [submitted] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return response.request().method() === 'POST' &&
          url.origin === idenplaneOrigin && url.pathname === `/realms/${realm}/login`;
      }),
      enterPassword(page, user.username, password),
    ]);
    expect(submitted.status(), 'The sign-in form handles the rejected credentials without a server error').toBeLessThan(500);
    await expectPasswordPage(page);
    await expect(page.locator('.auth-card .auth-error'),
      'The visitor sees Invalid credentials inside the hosted sign-in card').toHaveText('Invalid credentials');
    await expect(page.locator('link[href="/themes/idenplane/login/resources/css/auth.css"]'),
      'The rejection page links the Idenplane login stylesheet').toHaveCount(1);
  });

  await test.step('Sign in with the original directory password', () => accepted(user.password));
  await test.step('Show the themed sign-in error for a wrong password', () => refused('Wrong-dummy-42!'));
  await test.step('Change the directory password and sign in with the new one', async () => {
    changePassword();
    await accepted(rotatedPassword);
  });
  await test.step('Refuse the original password after the directory change', () => refused(user.password));
  await test.step('Refuse the current password after the directory account is disabled', async () => {
    disable();
    await refused(rotatedPassword);
  });
}
