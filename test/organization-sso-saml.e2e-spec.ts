import type { INestApplication } from '@nestjs/common';
import { inflateRawSync } from 'zlib';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { forgetCachedRealm } from './helpers/realm-cache';
import { authorizeUrl, codeFrom } from './helpers/auth-flow';
import { CryptoService } from '../src/crypto/crypto.service';
import {
  encodeResponse,
  makeFakeIdp,
  newId,
  responseXml,
  type FakeIdp,
} from '../src/broker/saml/__mocks__/fake-saml-idp';
import { spEndpoints } from '../src/broker/saml/saml-sp-messages';
import { pemBody } from '../src/broker/saml/saml-sp-credentials';
import {
  buildLogoutRequest,
  readLogoutRequest,
  redirectBindingUrl,
} from '../src/saml/saml-messages';
import { parseStrictXml } from '../src/saml/saml-request-verifier';

/**
 * An organization's own SAML identity provider, connected in the
 * organization admin portal, with the SAML broker's encrypted assertions
 * and Single Logout: the provider the portal makes from pasted metadata
 * gets the broker's defaults (encryption accepted, not required; RSA 1.5
 * off; Single Logout from the metadata), an encrypted assertion signs in,
 * the provider is trusted for the organization's verified domain only, and
 * signing out of such a session goes through the IdP (both directions).
 */
describe('Organization SSO through SAML: encryption, domain trust, Single Logout (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let idp: FakeIdp;
  let encryptionCertificatePem: string;

  const REALM = 'e2e-org-sso-saml';
  const SLUG = 'acme';
  const ALIAS = `org-${SLUG}`;
  const IDP_SSO = 'https://idp.acme.example/saml/sso';
  const IDP_SLO = 'https://idp.acme.example/saml/slo';
  const ids: Record<string, string> = {};
  const sp = () =>
    spEndpoints(
      process.env['BASE_URL'] ?? 'http://localhost:3000',
      REALM,
      ALIAS,
    );

  const metadataXml = () => `<?xml version="1.0"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${idp.entityId}">
  <IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <KeyDescriptor use="signing"><KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#"><X509Data><X509Certificate>${pemBody(idp.certificatePem)}</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
    <SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${IDP_SLO}"/>
    <NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:persistent</NameIDFormat>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${IDP_SSO}"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;

  const user = async (username: string, email: string) => {
    const u = await ctx.prisma.user.create({
      data: {
        realmId: seeded.realm.id,
        username,
        email,
        emailVerified: true,
        enabled: true,
      },
    });
    ids[username] = u.id;
  };

  /** A browser with an SSO session made for the user directly. */
  const sessionFor = async (username: string) => {
    const token = `org-sso-saml-session-${username}-${Math.random()}`;
    await ctx.prisma.loginSession.create({
      data: {
        userId: ids[username],
        realmId: seeded.realm.id,
        tokenHash: app.get(CryptoService).sha256(token),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const browser = new Browser(app);
    browser.jar.set('IDENPLANE_SESSION', token);
    return browser;
  };

  beforeAll(async () => {
    idp = await makeFakeIdp('https://idp.acme.example/saml');
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { orgAdminPortalEnabled: true, adminEventsEnabled: false },
    });
    await forgetCachedRealm(seeded.realm);
    const org = await ctx.prisma.organization.create({
      data: {
        realmId: seeded.realm.id,
        slug: SLUG,
        name: 'Acme',
        verifiedDomains: ['acme.example'],
      },
    });
    await user('alice', 'alice@acme.example');
    await user('carol', 'carol@acme.example');
    await user('victim', 'victim@other.example');
    await ctx.prisma.organizationMember.create({
      data: { organizationId: org.id, userId: ids['alice'], role: 'owner' },
    });

    // The owner connects the organization's IdP by pasting its metadata.
    const alice = await sessionFor('alice');
    const csrf = csrfFrom((await alice.get(`/realms/${REALM}/account`)).text);
    const saved = await alice.post(
      `/realms/${REALM}/account/organizations/${SLUG}/sso/saml`,
      { metadataXml: metadataXml(), _csrf: csrf },
    );
    expect([302, 303]).toContain(saved.status);
    expect(decodeURIComponent(String(saved.headers['location']))).not.toContain(
      'error=',
    );

    const metadata = await request(app.getHttpServer()).get(
      `/realms/${REALM}/broker/${ALIAS}/saml/metadata`,
    );
    expect(metadata.status).toBe(200);
    const body =
      /<md:KeyDescriptor use="encryption">[\s\S]*?<ds:X509Certificate>([^<]+)</.exec(
        metadata.text,
      )![1];
    encryptionCertificatePem = `-----BEGIN CERTIFICATE-----\n${body.trim()}\n-----END CERTIFICATE-----\n`;
    expect(metadata.text).toContain(
      `<md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${sp().sloUrl}"/>`,
    );
  }, 60_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  /** /auth with the provider as hint → the AuthnRequest at the IdP. */
  const toIdp = async (browser: Browser) => {
    let res = await browser.get(authorizeUrl(REALM, { kc_idp_hint: ALIAS }));
    let location = res.headers['location'] as string;
    for (let hop = 0; hop < 6 && !location.startsWith(IDP_SSO); hop++) {
      expect(res.status).toBe(302);
      res = await browser.get(location);
      location = res.headers['location'] as string;
    }
    const url = new URL(location);
    expect(`${url.origin}${url.pathname}`).toBe(IDP_SSO);
    const xml = inflateRawSync(
      Buffer.from(url.searchParams.get('SAMLRequest') as string, 'base64'),
    ).toString('utf-8');
    return {
      requestId: /ID="([^"]+)"/.exec(xml)![1],
      relayState: url.searchParams.get('RelayState') as string,
    };
  };

  /** An encrypted sign-in through the organization's IdP. */
  const signIn = async (
    nameId: string,
    email: string,
    sessionIndex = `_sess-${nameId}`,
  ) => {
    const browser = new Browser(app);
    const { requestId, relayState } = await toIdp(browser);
    const acs = await request(app.getHttpServer())
      .post(`/realms/${REALM}/broker/${ALIAS}/saml/acs`)
      .type('form')
      .send({
        SAMLResponse: encodeResponse(
          responseXml({
            idp,
            spEntityId: sp().entityId,
            acsUrl: sp().acsUrl,
            requestId,
            nameId,
            assertionId: sessionIndex,
            attributes: { email: [email] },
            encrypt: { certificatePem: encryptionCertificatePem },
          }),
        ),
        RelayState: relayState,
      });
    return { browser, acs };
  };

  it('makes the provider with the broker defaults and Single Logout from the metadata', async () => {
    const provider = await ctx.prisma.identityProvider.findUniqueOrThrow({
      where: { realmId_alias: { realmId: seeded.realm.id, alias: ALIAS } },
    });
    expect(provider).toMatchObject({ providerType: 'saml', trustEmail: false });
    expect(provider.samlConfig).toMatchObject({
      entityId: idp.entityId,
      ssoUrl: IDP_SSO,
      wantAssertionsEncrypted: false,
      allowRsa15KeyTransport: false,
      sloUrl: IDP_SLO,
      sloBinding: 'redirect',
    });
    // The SP encryption key pair is made on first use and sealed at rest.
    const key = await ctx.prisma.samlBrokerEncryptionKey.findUniqueOrThrow({
      where: { identityProviderId: provider.id },
    });
    expect(key.privateKey).not.toContain('PRIVATE KEY');
    expect(app.get(CryptoService).decrypt(key.privateKey)).toContain(
      'PRIVATE KEY',
    );
  });

  it('signs in with an encrypted assertion and links an account of the verified domain', async () => {
    const { browser, acs } = await signIn('acme-carol', 'carol@acme.example');
    expect(acs.status).toBe(303);
    codeFrom(
      (await browser.get(acs.headers['location'] as string)).headers[
        'location'
      ],
    );
    const link = await ctx.prisma.federatedIdentity.findFirst({
      where: { externalUserId: 'acme-carol' },
    });
    expect(link?.userId).toBe(ids['carol']);
    const upstream = await ctx.prisma.samlBrokerSession.findFirst({
      where: { nameId: 'acme-carol' },
    });
    expect(upstream).toMatchObject({
      sessionIndex: '_sess-acme-carol',
      bindingHash: null,
    });
    expect(upstream?.loginSessionId).toBeTruthy();
  });

  it('never links an account outside the verified domains, encrypted or not', async () => {
    const { browser, acs } = await signIn(
      'acme-victim',
      'victim@other.example',
    );
    if (acs.status === 303) {
      await browser.get(acs.headers['location'] as string);
    }
    const link = await ctx.prisma.federatedIdentity.findFirst({
      where: { externalUserId: 'acme-victim' },
    });
    expect(link?.userId).not.toBe(ids['victim']);
    expect(
      await ctx.prisma.loginSession.count({
        where: { userId: ids['victim'] },
      }),
    ).toBe(0);
  });

  it('signs out at the organization’s IdP too (SP-initiated)', async () => {
    const { browser, acs } = await signIn(
      'acme-carol',
      'carol@acme.example',
      '_sess-acme-carol-out',
    );
    expect(acs.status).toBe(303);
    await browser.get(acs.headers['location'] as string);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
    const sessions = await ctx.prisma.samlBrokerSession.findMany({
      where: { nameId: 'acme-carol', loginSessionId: { not: null } },
    });
    expect(sessions.length).toBeGreaterThan(0);

    const out = await browser.get(`/realms/${REALM}/account/logout`);
    expect(out.status).toBe(302);
    const url = new URL(out.headers['location'] as string);
    expect(`${url.origin}${url.pathname}`).toBe(IDP_SLO);
    expect(url.searchParams.get('Signature')).toBeTruthy();
    const logoutRequest = readLogoutRequest(
      parseStrictXml(
        inflateRawSync(
          Buffer.from(url.searchParams.get('SAMLRequest') as string, 'base64'),
        ).toString('utf-8'),
      ).documentElement,
    );
    expect(logoutRequest).toMatchObject({
      issuer: sp().entityId,
      nameId: 'acme-carol',
      sessionIndexes: ['_sess-acme-carol-out'],
    });
  });

  it('ends the session when the organization’s IdP signs the user out (IdP-initiated)', async () => {
    const { browser, acs } = await signIn('acme-dave', 'dave@acme.example');
    expect(acs.status).toBe(303);
    await browser.get(acs.headers['location'] as string);
    // A new account of the verified domain: its address counts as verified.
    const link = await ctx.prisma.federatedIdentity.findFirstOrThrow({
      where: { externalUserId: 'acme-dave' },
      include: { user: true },
    });
    expect(link.user).toMatchObject({
      email: 'dave@acme.example',
      emailVerified: true,
    });
    const upstream = await ctx.prisma.samlBrokerSession.findFirstOrThrow({
      where: { nameId: 'acme-dave', loginSessionId: { not: null } },
    });
    const logout = new URL(
      redirectBindingUrl({
        url: sp().sloUrl,
        parameter: 'SAMLRequest',
        xml: buildLogoutRequest({
          id: newId(),
          issueInstant: new Date(),
          issuer: idp.entityId,
          destination: sp().sloUrl,
          nameId: 'acme-dave',
          nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
          sessionIndex: '_sess-acme-dave',
        }),
        relayState: 'idp-state',
        privateKeyPem: idp.privateKeyPem,
      }),
    );
    const res = await browser.get(`${logout.pathname}${logout.search}`);
    expect(res.status).toBe(302);
    const back = new URL(res.headers['location'] as string);
    expect(`${back.origin}${back.pathname}`).toBe(IDP_SLO);
    expect(
      await ctx.prisma.loginSession.count({
        where: { id: upstream.loginSessionId! },
      }),
    ).toBe(0);
  });
});
