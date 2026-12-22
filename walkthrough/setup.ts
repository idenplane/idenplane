import { mkdir } from 'node:fs/promises';
import { chromium, expect, type FullConfig, type Page } from '@playwright/test';
import { admin, callbackListener, consoleMutation, signInAdmin, suffix, themes, type Client, type Install } from './fixtures';

async function createClient(page: Page, realm: string, redirect: string, clientId: string, publicClient = false) {
  await page.goto(`/console/realms/${realm}/clients/new`);
  await page.getByLabel('Client ID', { exact: true }).fill(clientId);
  await page.getByLabel('Name', { exact: true }).fill(clientId);
  await page.getByLabel('Client Type', { exact: true }).selectOption(publicClient ? 'PUBLIC' : 'CONFIDENTIAL');
  await page.getByLabel('Redirect URIs (one per line)', { exact: true }).fill(redirect);
  await page.getByLabel('Grant Types (comma-separated)', { exact: true }).fill('authorization_code, refresh_token');
  if (publicClient) await page.getByLabel('Require Consent', { exact: true }).check();
  const response = await consoleMutation(page, 'POST', `/admin/realms/${realm}/clients`, () =>
    page.getByRole('button', { name: 'Create Client', exact: true }).click());
  return await response.json() as Client;
}

export default async function setup(config: FullConfig) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: config.projects[0].use.baseURL, locale: 'en-US' });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const realms = {} as Install['realms'];
  const listener = await callbackListener();

  try {
    const { secret: adminTotp, code: adminCode } = await signInAdmin(page);
    for (const theme of themes) {
      const name = `walkthrough-${theme}-${suffix()}`;
      const consolePath = `/console/realms/${name}`;
      const apiPath = `/admin/realms/${name}`;
      await page.goto('/console/realms/create');
      await page.getByLabel('Name', { exact: true }).fill(name);
      await page.getByLabel('Display Name', { exact: true }).fill('Walkthrough');
      await consoleMutation(page, 'POST', '/admin/realms', () =>
        page.getByRole('button', { name: 'Create Realm', exact: true }).click());

      await page.goto(`${consolePath}/registration-settings`);
      await page.getByRole('checkbox', { name: 'Allow self-registration' }).check();
      await page.getByRole('checkbox', { name: 'Require email verification' }).check();
      const save = () => page.getByRole('button', { name: 'Save Changes', exact: true }).click();
      await consoleMutation(page, 'PUT', apiPath, save);

      await page.goto(consolePath);
      await page.getByRole('button', { name: 'Email', exact: true }).click();
      await page.getByPlaceholder('smtp.example.com', { exact: true }).fill('mail');
      await page.getByRole('spinbutton').fill('1025');
      await page.getByPlaceholder('noreply@example.com', { exact: true }).fill('walkthrough@example.test');
      await consoleMutation(page, 'PUT', apiPath, save);

      if (theme === 'midnight') {
        await page.getByRole('button', { name: 'Theme', exact: true }).click();
        // The theme selects have adjacent labels without for attributes.
        for (const label of ['Login Theme', 'Account Theme', 'Email Theme']) {
          await page.getByText(label, { exact: true }).locator('..').getByRole('combobox').selectOption(theme);
        }
        await consoleMutation(page, 'PUT', apiPath, save);
      }

      const redirect = `${listener.origin}/callback`;
      const confidential = await createClient(page, name, redirect, 'walkthrough-web');
      const publicClient = await createClient(page, name, redirect, 'walkthrough-public', true);
      const mfaClient = await createClient(page, name, redirect, 'walkthrough-mfa');
      // The console has no fields for these two client settings.
      await admin(page.request, 'PATCH', `${apiPath}/clients/${confidential.id}`, {
        postLogoutRedirectUris: [`${listener.origin}/signed-out`],
      });
      await admin(page.request, 'PATCH', `${apiPath}/clients/${mfaClient.id}`, {
        requiredAcr: 'urn:idenplane:acr:mfa',
      });
      expect(confidential.clientSecret, 'The console issues a secret for the confidential application').toBeTruthy();
      realms[theme] = { name, confidential, publicClient, mfaClient };
    }
    // Reuse the enrolled session in fresh browser contexts without replaying
    // a one-time code or writing browser state to the test artifacts.
    const adminCookie = (await context.cookies()).find(({ name }) => name === 'admin_rt');
    if (!adminCookie) throw new Error('The console did not issue an admin session cookie');
    process.env.WALKTHROUGH_SETUP = JSON.stringify({
      origin: listener.origin, realms, adminTotp, adminCode, adminCookie,
    } satisfies Install);
    await context.tracing.stop();
  } catch (error) {
    await mkdir('test-results/setup', { recursive: true });
    await page.screenshot({ path: 'test-results/setup/screenshot.png', timeout: 3_000 }).catch(() => {});
    await context.tracing.stop({ path: 'test-results/setup/trace.zip' }).catch(() => {});
    await listener.close();
    throw error;
  } finally {
    await browser.close();
  }

  return () => listener.close();
}
