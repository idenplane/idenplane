import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { PASSWORD, createUser, withRuntimeEnv } from './helpers/auth-flow';
import {
  makeFakeIdp,
  type FakeIdp,
} from '../src/broker/saml/__mocks__/fake-saml-idp';
import {
  STATUS_SUCCESS,
  buildLogoutRequest,
  buildLogoutResponse,
  readLogoutRequest,
  readLogoutResponse,
  redirectBindingUrl,
} from '../src/saml/saml-messages';
import { parseStrictXml } from '../src/saml/saml-request-verifier';

/**
 * SAML service provider metadata import, IdP-initiated SSO and Single
 * Logout, Idenplane as the IdP, through the real HTTP endpoints.
 */
describe('SAML SP metadata, IdP-initiated SSO and Single Logout (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let restoreEnv: () => void;
  let spA: FakeIdp;
  let spB: FakeIdp;
  let userSeq = 0;

  const REALM = 'e2e-saml-slo';
  const BASE = process.env['BASE_URL'] ?? 'http://localhost:3000';
  const SLO = `${BASE}/realms/${REALM}/protocol/saml`;
  const A = 'https://a.example.test/metadata';
  const B = 'https://b.example.test/metadata';
  const admin = (r: request.Test) =>
    r.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const body = (pem: string) =>
    pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');

  const metadataOf = (
    entityId: string,
    sp: FakeIdp,
    host: string,
  ) => `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">
  <md:SPSSODescriptor AuthnRequestsSigned="true" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${body(sp.certificatePem)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://${host}/slo"/>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://${host}/acs" index="0" isDefault="true"/>
  </md:SPSSODescriptor>
</md:EntityDescriptor>`;

  /** Registers an SP from its metadata, as the admin console does. */
  const registerFromMetadata = async (
    entityId: string,
    sp: FakeIdp,
    host: string,
    extra: Record<string, unknown> = {},
  ) => {
    const read = await admin(
      request(app.getHttpServer())
        .post(`/admin/realms/${REALM}/saml-service-providers/metadata`)
        .send({ xml: metadataOf(entityId, sp, host) }),
    );
    expect(read.status).toBe(200);
    const created = await admin(
      request(app.getHttpServer())
        .post(`/admin/realms/${REALM}/saml-service-providers`)
        .send({ name: host, ...read.body.fields, ...extra }),
    );
    expect(created.status).toBe(201);
    return created.body as { id: string };
  };

  const samlResponseOf = (html: string, acs: string) => {
    expect(html).toContain(`action="${acs}"`);
    const value = /name="SAMLResponse" value="([^"]+)"/.exec(html)?.[1];
    return Buffer.from(value as string, 'base64').toString('utf-8');
  };

  /** An AuthnRequest from an SP (unsigned is refused: it has a certificate). */
  const signedAuthnRequestUrl = (
    entityId: string,
    sp: FakeIdp,
    acs: string,
  ) => {
    const xml = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_${randomUUID()}" Version="2.0" IssueInstant="${new Date().toISOString()}" AssertionConsumerServiceURL="${acs}"><saml:Issuer>${entityId}</saml:Issuer></samlp:AuthnRequest>`;
    const url = redirectBindingUrl({
      url: SLO,
      parameter: 'SAMLRequest',
      xml,
      relayState: null,
      privateKeyPem: sp.privateKeyPem,
    });
    return url.slice(BASE.length);
  };

  const signIn = async (browser: Browser, username: string) => {
    const page = await browser.get(`/realms/${REALM}/login?saml=1`);
    const login = await browser.post(`/realms/${REALM}/login`, {
      username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
    expect(login.headers['location']).toBe(
      `/realms/${REALM}/protocol/saml/resume`,
    );
    return browser.get(`/realms/${REALM}/protocol/saml/resume`);
  };

  const messageOf = (location: string, param: string) =>
    parseStrictXml(
      inflateRawSync(
        Buffer.from(new URL(location).searchParams.get(param)!, 'base64'),
      ).toString('utf-8'),
    ).documentElement;

  beforeAll(async () => {
    restoreEnv = withRuntimeEnv(undefined);
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    spA = await makeFakeIdp(A);
    spB = await makeFakeIdp(B);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
    restoreEnv();
  });

  it('imports SP metadata and refuses a document with a DTD', async () => {
    const read = await admin(
      request(app.getHttpServer())
        .post(`/admin/realms/${REALM}/saml-service-providers/metadata`)
        .send({ xml: metadataOf(A, spA, 'a.example.test') }),
    );
    expect(read.status).toBe(200);
    expect(read.body.fields).toEqual(
      expect.objectContaining({
        entityId: A,
        acsUrl: 'https://a.example.test/acs',
        sloUrl: 'https://a.example.test/slo',
        sloBinding: 'redirect',
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        signAssertions: true,
      }),
    );
    expect(read.body.fields.certificate).toContain('BEGIN CERTIFICATE');

    const xxe = await admin(
      request(app.getHttpServer())
        .post(`/admin/realms/${REALM}/saml-service-providers/metadata`)
        .send({
          xml: '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>',
        }),
    );
    expect(xxe.status).toBe(400);
    const unauthenticated = await request(app.getHttpServer())
      .post(`/admin/realms/${REALM}/saml-service-providers/metadata`)
      .send({ xml: metadataOf(A, spA, 'a.example.test') });
    expect(unauthenticated.status).toBe(401);
  });

  describe('with two service providers', () => {
    beforeAll(async () => {
      await registerFromMetadata(A, spA, 'a.example.test', {
        idpInitiatedSsoEnabled: true,
        idpInitiatedSsoUrlName: 'app-a',
        idpInitiatedSsoRelayState: '/home',
      });
      await registerFromMetadata(B, spB, 'b.example.test');
    });

    it('IdP-initiated SSO: signs in, then posts an unsolicited signed response', async () => {
      const user = await createUser(
        ctx.prisma,
        seeded.realm.id,
        `slo-${++userSeq}`,
      );
      const browser = new Browser(app);
      const start = await browser.get(
        `/realms/${REALM}/protocol/saml/clients/app-a?RelayState=deep-link`,
      );
      expect(start.status).toBe(302);
      expect(start.headers['location']).toBe(`/realms/${REALM}/login?saml=1`);
      const resumed = await signIn(browser, user.username);
      expect(resumed.status).toBe(200);
      const response = samlResponseOf(
        resumed.text,
        'https://a.example.test/acs',
      );
      expect(response).not.toContain('InResponseTo');
      expect(response).toContain('SignatureValue');
      expect(resumed.text).toContain('value="deep-link"');

      // Signed in already: answered at once, with the SP's default RelayState.
      const again = await browser.get(
        `/realms/${REALM}/protocol/saml/clients/app-a`,
      );
      expect(again.status).toBe(200);
      expect(again.text).toContain('value="/home"');
    });

    it('IdP-initiated SSO is off unless turned on', async () => {
      const off = await request(app.getHttpServer()).get(
        `/realms/${REALM}/protocol/saml/clients/unknown`,
      );
      expect(off.status).toBe(404);
    });

    it('Single Logout round trip: SP A logs out, SP B is logged out, A gets its answer', async () => {
      const user = await createUser(
        ctx.prisma,
        seeded.realm.id,
        `slo-${++userSeq}`,
      );
      const browser = new Browser(app);

      // Signed in to A (SP-initiated) and then B (SSO session).
      await browser.get(
        signedAuthnRequestUrl(A, spA, 'https://a.example.test/acs'),
      );
      const atA = await signIn(browser, user.username);
      const sessionIndexA = /SessionIndex="([^"]+)"/.exec(
        samlResponseOf(atA.text, 'https://a.example.test/acs'),
      )?.[1];
      expect(sessionIndexA).toBeTruthy();
      const atB = await browser.get(
        signedAuthnRequestUrl(B, spB, 'https://b.example.test/acs'),
      );
      expect(atB.status).toBe(200);
      const sessionCookie = browser.jar.get('IDENPLANE_SESSION');
      expect(sessionCookie).toBeTruthy();

      // A's signed LogoutRequest (HTTP-Redirect).
      const requestId = `_${randomUUID()}`;
      const logoutFromA = redirectBindingUrl({
        url: SLO,
        parameter: 'SAMLRequest',
        xml: buildLogoutRequest({
          id: requestId,
          issueInstant: new Date(),
          issuer: A,
          destination: SLO,
          nameId: user.email as string,
          nameIdFormat:
            'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
          sessionIndex: sessionIndexA as string,
        }),
        relayState: 'a-relay',
        privateKeyPem: spA.privateKeyPem,
      });
      const toB = await browser.get(logoutFromA.slice(BASE.length));
      expect(toB.status).toBe(302);
      const location = toB.headers['location'] as string;
      expect(
        location.startsWith('https://b.example.test/slo?SAMLRequest='),
      ).toBe(true);
      // The session is over already.
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
      const sent = readLogoutRequest(messageOf(location, 'SAMLRequest'));
      expect(sent.nameId).toBe(user.email);

      // A replay of A's request is refused.
      const replay = await new Browser(app).get(logoutFromA.slice(BASE.length));
      expect(replay.status).toBe(400);

      // B answers; A gets a signed LogoutResponse with its RelayState.
      const fromB = redirectBindingUrl({
        url: SLO,
        parameter: 'SAMLResponse',
        xml: buildLogoutResponse({
          id: `_${randomUUID()}`,
          issueInstant: new Date(),
          issuer: B,
          destination: SLO,
          inResponseTo: sent.id,
          statusCode: STATUS_SUCCESS,
        }),
        relayState: new URL(location).searchParams.get('RelayState'),
        privateKeyPem: spB.privateKeyPem,
      });
      const toA = await browser.get(fromB.slice(BASE.length));
      expect(toA.status).toBe(302);
      const back = toA.headers['location'] as string;
      expect(back.startsWith('https://a.example.test/slo?SAMLResponse=')).toBe(
        true,
      );
      const params = new URL(back).searchParams;
      expect(params.get('RelayState')).toBe('a-relay');
      expect(params.get('Signature')).toBeTruthy();
      const answer = readLogoutResponse(messageOf(back, 'SAMLResponse'));
      expect(answer.inResponseTo).toBe(requestId);
      expect(answer.statusCode).toBe(STATUS_SUCCESS);

      // The old session cookie no longer signs anyone in.
      const stale = new Browser(app);
      stale.jar.set('IDENPLANE_SESSION', sessionCookie as string);
      const sso = await stale.get(
        signedAuthnRequestUrl(A, spA, 'https://a.example.test/acs'),
      );
      expect(sso.status).toBe(302);
      expect(sso.headers['location']).toBe(`/realms/${REALM}/login?saml=1`);
    });

    it('account sign-out logs the SAML service providers out', async () => {
      const user = await createUser(
        ctx.prisma,
        seeded.realm.id,
        `slo-${++userSeq}`,
      );
      const browser = new Browser(app);
      await browser.get(
        signedAuthnRequestUrl(B, spB, 'https://b.example.test/acs'),
      );
      await signIn(browser, user.username);

      const out = await browser.get(`/realms/${REALM}/account/logout`);
      expect(out.headers['location']).toBe(
        `/realms/${REALM}/protocol/saml/logout`,
      );
      const toB = await browser.get(out.headers['location'] as string);
      expect(toB.status).toBe(302);
      const location = toB.headers['location'] as string;
      expect(
        location.startsWith('https://b.example.test/slo?SAMLRequest='),
      ).toBe(true);
      expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
      const sent = readLogoutRequest(messageOf(location, 'SAMLRequest'));

      const fromB = redirectBindingUrl({
        url: SLO,
        parameter: 'SAMLResponse',
        xml: buildLogoutResponse({
          id: `_${randomUUID()}`,
          issueInstant: new Date(),
          issuer: B,
          destination: SLO,
          inResponseTo: sent.id,
          statusCode: STATUS_SUCCESS,
        }),
        relayState: new URL(location).searchParams.get('RelayState'),
        privateKeyPem: spB.privateKeyPem,
      });
      const done = await browser.get(fromB.slice(BASE.length));
      expect(done.headers['location']).toBe(
        `/realms/${REALM}/login?signedOut=1`,
      );
    });
  });
});
