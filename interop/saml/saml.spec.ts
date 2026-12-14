import { X509Certificate } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { expect, test, type Page, type Request } from '@playwright/test';
import { consoleMutation, signInAdmin } from '../../walkthrough/fixtures';
import { enterPassword } from '../../walkthrough/sign-in';
import { adminRealm, groupName, idenplaneOrigin, issuer, realm, saml, user } from '../apps.mjs';
import { expectPasswordPage } from '../flow';
import { configureIdp, metadataUrl, samlAdmin, samlProtocol, testList, testSource } from './setup.mjs';

const spName = 'SimpleSAMLphp';
const nameIdFormat = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress';
const adminPath = `/admin${adminRealm}/saml-service-providers`;
const samlSuccess = 'urn:oasis:names:tc:SAML:2.0:status:Success';

function fields(request: Request) {
  return request.method() === 'POST' ? new URLSearchParams(request.postData() ?? '') : new URL(request.url()).searchParams;
}

function endpoint(request: Request) {
  const url = new URL(request.url());
  return url.origin + url.pathname;
}

function samlXml(request: Request, field: 'SAMLRequest' | 'SAMLResponse') {
  const message = fields(request).get(field);
  expect(message, `The browser carries the application’s ${field} message`).toBeTruthy();
  const bytes = Buffer.from(message!, 'base64');
  return (request.method() === 'GET' ? inflateRawSync(bytes) : bytes).toString();
}

async function messageDetails(page: Page, xml: string) {
  // A blank page of the same browser parses the message: the visitor's page
  // may already be navigating on after the binding's POST.
  const parser = await page.context().newPage();
  try {
    return await parser.evaluate((body) => {
    const doc = new DOMParser().parseFromString(body, 'application/xml');
    return {
      type: doc.documentElement.localName,
      id: doc.documentElement.getAttribute('ID'),
      inResponseTo: doc.documentElement.getAttribute('InResponseTo'),
      status: Array.from(doc.getElementsByTagNameNS('urn:oasis:names:tc:SAML:2.0:protocol', 'StatusCode'),
        (element) => element.getAttribute('Value')),
    };
    }, xml);
  } finally {
    await parser.close();
  }
}

async function registerSp(page: Page) {
  await signInAdmin(page);
  await page.goto(`${idenplaneOrigin}/console/realms/${realm}`);
  await page.getByRole('link', { name: 'SAML Providers', exact: true }).click();
  await page.getByRole('link', { name: 'Add Service Provider', exact: true }).click();
  await expect(page, 'The administrator reaches the SAML provider creation form')
    .toHaveURL(`${idenplaneOrigin}${samlAdmin}/create`);

  const response = await page.request.get(metadataUrl);
  expect(response.ok(), 'SimpleSAMLphp publishes its own service provider metadata').toBe(true);
  const xml = await response.text();
  const { entityId, acsUrl, sloUrl, certificate } = await page.evaluate((source) => {
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    const md = 'urn:oasis:names:tc:SAML:2.0:metadata';
    const sp = doc.getElementsByTagNameNS(md, 'SPSSODescriptor')[0];
    const children = (name: string) => Array.from(sp?.getElementsByTagNameNS(md, name) ?? []);
    const location = (name: string, binding: string) => children(name)
      .find((element) => element.getAttribute('Binding') === `urn:oasis:names:tc:SAML:2.0:bindings:${binding}`)
      ?.getAttribute('Location');
    const signing = children('KeyDescriptor')
      .find((element) => !element.hasAttribute('use') || element.getAttribute('use') === 'signing');
    return {
      entityId: sp?.parentElement?.getAttribute('entityID'),
      acsUrl: location('AssertionConsumerService', 'HTTP-POST'),
      sloUrl: location('SingleLogoutService', 'HTTP-Redirect'),
      certificate: signing?.getElementsByTagNameNS('http://www.w3.org/2000/09/xmldsig#', 'X509Certificate')[0]
        ?.textContent?.replace(/\s+/g, ''),
    };
  }, xml);
  expect(entityId, 'The metadata identifies this SimpleSAMLphp authentication source').toBe(metadataUrl);
  expect(acsUrl, 'The metadata supplies a browser-visible ACS endpoint').toContain(`${saml.origin}/`);
  expect(sloUrl, 'The metadata supplies a browser-visible Single Logout endpoint').toContain(`${saml.origin}/`);
  expect(certificate, 'The metadata contains the SP’s signing certificate').toBeTruthy();

  await page.getByLabel('Metadata XML', { exact: true }).fill(xml);
  await consoleMutation(page, 'POST', `${adminPath}/metadata`, () =>
    page.getByRole('button', { name: 'Import metadata', exact: true }).click());
  await expect(page.getByLabel('Entity ID *', { exact: true }), 'The import fills in the SimpleSAMLphp entity ID').toHaveValue(entityId!);
  await expect(page.getByLabel('ACS URL *', { exact: true }), 'The import fills in the SP’s ACS URL').toHaveValue(acsUrl!);
  await expect(page.getByLabel('SLO URL', { exact: true }), 'The import fills in the SP’s Single Logout URL').toHaveValue(sloUrl!);
  const cert = page.getByLabel('Certificate', { exact: true });
  await expect(cert, 'The import fills in the SP’s X.509 certificate').toHaveValue(/-----BEGIN CERTIFICATE-----/);
  expect(new X509Certificate(await cert.inputValue()).raw.toString('base64'),
    'The certificate in the form matches the one SimpleSAMLphp published').toEqual(certificate);

  await page.getByLabel('Name *', { exact: true }).fill(spName);
  await page.getByLabel('Name ID Format', { exact: true }).selectOption(nameIdFormat);
  await page.getByRole('checkbox', { name: 'Allow IdP-initiated SSO', exact: true }).check();
  await page.getByLabel('IdP-initiated SSO URL Name *', { exact: true }).fill(saml.authSource);
  const saved = await consoleMutation(page, 'POST', adminPath, () =>
    page.getByRole('button', { name: 'Create', exact: true }).click());
  const { id } = await saved.json();
  await page.getByRole('checkbox', { name: "Send the user's groups", exact: true }).check();
  await consoleMutation(page, 'PUT', `${adminPath}/${id}`, () =>
    page.getByRole('button', { name: 'Save Changes', exact: true }).click());
  return { acsUrl: acsUrl!, sloUrl: sloUrl! };
}

const sourceLink = (page: Page) => page.locator(`a[href$="/admin/test/${saml.authSource}"]`);

async function openSpTestList(page: Page) {
  await page.goto(testList);
  const source = sourceLink(page);
  const password = page.getByLabel('Password', { exact: true });
  await expect(source.or(password), 'SimpleSAMLphp shows the test source or asks for its admin password').toBeVisible();
  if (await password.isVisible()) {
    await password.fill('Saml-dummy-42!');
    await page.getByRole('button', { name: /^log\s*in$/i }).click();
  }
  await expect(source, 'The SimpleSAMLphp admin test page offers the interop authentication source').toBeVisible();
}

async function beginSpLogin(page: Page) {
  await openSpTestList(page);
  const [request] = await Promise.all([
    page.waitForRequest((request) => endpoint(request) === samlProtocol && fields(request).has('SAMLRequest')),
    sourceLink(page).click(),
  ]);
  return request;
}

async function signedIn(page: Page) {
  await expect(page, 'The visitor returns to the SimpleSAMLphp authentication test page').toHaveURL((url) =>
    url.origin + url.pathname === testSource);
  for (const [row, value, label] of [
    [/^(?:(?:saml2?|saml:sp:|subject)\s*)?name\s*id\b/i, user.email, 'NameID'],
    [/^email\b/, user.email, 'email'],
    [/^firstName\b/, user.firstName, 'first name'],
    [/^lastName\b/, user.lastName, 'last name'],
    [/^groups\b/, groupName, 'group'],
  ] as const) {
    await expect(page.getByRole('row', { name: row }).getByText(value, { exact: true }),
      `SimpleSAMLphp shows ${value} as the visitor’s ${label}`).toBeVisible();
  }
}

function postToAcs(page: Page, acsUrl: string) {
  return page.waitForRequest((request) =>
    request.isNavigationRequest() && request.method() === 'POST' && endpoint(request) === acsUrl &&
    fields(request).has('SAMLResponse'));
}

test('SimpleSAMLphp imports metadata, signs in, reuses the IdP session and signs out', async ({ page, browser }) => {
  const consoleContext = await browser.newContext({ baseURL: idenplaneOrigin, locale: 'en-US' });
  const { acsUrl, sloUrl } = await test.step('Import the SP metadata through the Idenplane admin console', async () => {
    try {
      return await registerSp(await consoleContext.newPage());
    } finally {
      await consoleContext.close();
    }
  });
  await test.step('Configure SimpleSAMLphp from Idenplane’s published IdP descriptor', configureIdp);

  await test.step('Sign in after using Back, Forward and reload on the hosted sign-in', async () => {
    const started = await beginSpLogin(page);
    await expectPasswordPage(page);
    const original = await messageDetails(page, samlXml(started, 'SAMLRequest'));
    const relay = fields(started).get('RelayState');
    expect(original.type, 'SimpleSAMLphp sends an AuthnRequest').toBe('AuthnRequest');
    expect(original.id, 'The SimpleSAMLphp sign-in request has an ID').toBeTruthy();
    expect(relay, 'SimpleSAMLphp sends a return location with the sign-in request').toBeTruthy();

    await page.goBack();
    await expect(page, 'Back returns the visitor to SimpleSAMLphp').toHaveURL((url) => url.origin === saml.origin);
    await page.goForward();
    await expectPasswordPage(page);
    await page.reload();
    await expectPasswordPage(page);
    const [returned] = await Promise.all([postToAcs(page, acsUrl), enterPassword(page, user.username, user.password)]);
    expect(fields(returned).get('RelayState'), 'SimpleSAMLphp gets back its original RelayState after the reload').toBe(relay);
    expect(await messageDetails(page, samlXml(returned, 'SAMLResponse')),
      'SimpleSAMLphp receives a successful response to its original AuthnRequest after the reload')
      .toMatchObject({ inResponseTo: original.id, status: [samlSuccess] });
    await signedIn(page);
  });

  await test.step('Sign in again with only the Idenplane session cookie', async () => {
    const sso = await browser.newContext({ locale: 'en-US' });
    try {
      const cookies = (await page.context().cookies(issuer)).filter(({ name }) => name === 'IDENPLANE_SESSION');
      expect(cookies, 'The first sign-in leaves an Idenplane session').toHaveLength(1);
      await sso.addCookies(cookies);
      const second = await sso.newPage();
      const passwordPages: string[] = [];
      second.on('response', (response) => {
        if (response.request().isNavigationRequest() && response.status() === 200 &&
            endpoint(response.request()) === `${issuer}/login`) {
          passwordPages.push(response.url());
        }
      });
      await Promise.all([postToAcs(second, acsUrl), beginSpLogin(second)]);
      await signedIn(second);
      expect(passwordPages, 'The visitor never reaches Idenplane’s password page during SSO').toEqual([]);
    } finally {
      await sso.close();
    }
  });

  await test.step('Sign out from SimpleSAMLphp and confirm that Idenplane asks for the password again', async () => {
    const [sent, returned] = await Promise.all([
      page.waitForRequest((request) => endpoint(request) === samlProtocol && fields(request).has('SAMLRequest')),
      page.waitForRequest((request) => endpoint(request) === sloUrl && fields(request).has('SAMLResponse')),
      // The test page's SAML logout, not the admin menu's "Log out".
      page.getByRole('link', { name: 'Logout', exact: true }).click(),
    ]);
    const logout = await messageDetails(page, samlXml(sent, 'SAMLRequest'));
    expect(logout.type, 'SimpleSAMLphp starts Single Logout with a LogoutRequest').toBe('LogoutRequest');
    expect(logout.id, 'The SP’s Single Logout request has an ID').toBeTruthy();
    expect(await messageDetails(page, samlXml(returned, 'SAMLResponse')),
      'SimpleSAMLphp receives a successful answer to its Single Logout request').toMatchObject({
      type: 'LogoutResponse', status: [samlSuccess], inResponseTo: logout.id,
    });
    await expect(page, 'The visitor lands back on SimpleSAMLphp after Single Logout').toHaveURL((url) => url.origin === saml.origin);
    await expect(page.getByText(/\b(?:you (?:are|have been) (?:now )?logged out|successfully logged out|logged out successfully)\b/i),
      'SimpleSAMLphp shows its logged-out confirmation').toBeVisible();
    await beginSpLogin(page);
    await expectPasswordPage(page);
  });

  await test.step('Use Idenplane’s application link for IdP-initiated SSO', async () => {
    const portal = await browser.newContext({ locale: 'en-US' });
    try {
      const initiated = await portal.newPage();
      await openSpTestList(initiated);
      await initiated.goto(`${samlProtocol}/clients/${saml.authSource}?${new URLSearchParams({ RelayState: testSource })}`);
      await expectPasswordPage(initiated);
      const [returned] = await Promise.all([postToAcs(initiated, acsUrl),
        enterPassword(initiated, user.username, user.password)]);
      expect(await messageDetails(initiated, samlXml(returned, 'SAMLResponse')),
        'SimpleSAMLphp receives a successful IdP-initiated response without an AuthnRequest').toMatchObject({
        inResponseTo: null, status: [samlSuccess],
      });
      expect(fields(returned).get('RelayState'), 'The portal’s RelayState returns the visitor to the SP test page').toBe(testSource);
      await signedIn(initiated);
    } finally {
      await portal.close();
    }
  });
});
