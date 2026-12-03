import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import type { IdentityProvider, Realm } from '@prisma/client';
import {
  SAML_BROKER_LOGOUT_TYPE,
  SAML_BROKER_SESSION_COOKIE,
  SamlBrokerLogoutService,
  decodeLogoutMessage,
  type UpstreamSamlSession,
} from './saml-broker-logout.service.js';
import { makeFakeIdp, newId, type FakeIdp } from './__mocks__/fake-saml-idp.js';
import {
  STATUS_SUCCESS,
  buildLogoutRequest,
  buildLogoutResponse,
  readLogoutRequest,
  readLogoutResponse,
  redirectBindingUrl,
  signEnveloped,
} from '../../saml/saml-messages.js';
import {
  parseRedirectQuery,
  parseStrictXml,
  spVerificationKey,
  verifyRedirectSignature,
  verifySignedRoot,
} from '../../saml/saml-request-verifier.js';
import { SESSION_COOKIE } from '../../authn-core/cookies.js';
import type { SamlInboundLogout } from '../../saml/saml-logout.service.js';

/**
 * Single Logout with an upstream SAML IdP, both ways: Idenplane's signed
 * LogoutRequest and the IdP's LogoutResponse, and the IdP's own signed
 * LogoutRequest ending the matching sessions. Keys are made here.
 */

const BASE_URL = 'https://iam.example.com';
const REALM = { id: 'realm-1', name: 'acme' } as Realm;
const SP_ENTITY = `${BASE_URL}/realms/acme/broker/okta/saml/metadata`;
const SP_SLO = `${BASE_URL}/realms/acme/broker/okta/saml/slo`;
const IDP_SLO = 'https://idp.example.test/slo';

const realmKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

type Row = Record<string, any>;

function fakeRes() {
  const res: any = {
    locals: {},
    cookies: {} as Record<string, string>,
    cleared: [] as string[],
    headers: {} as Record<string, string>,
    status: undefined as number | undefined,
    location: undefined as string | undefined,
    body: undefined as string | undefined,
    cookie: jest.fn((name: string, value: string) => {
      res.cookies[name] = value;
    }),
    clearCookie: jest.fn((name: string) => {
      res.cleared.push(name);
    }),
    redirect: jest.fn((status: number, url: string) => {
      res.status = status;
      res.location = url;
    }),
    setHeader: jest.fn((k: string, v: string) => {
      res.headers[k] = v;
    }),
    type: jest.fn(() => ({
      send: (body: string) => {
        res.body = body;
      },
    })),
  };
  return res;
}

let idpKeys: FakeIdp;
let otherKeys: FakeIdp;
beforeAll(async () => {
  idpKeys = await makeFakeIdp();
  otherKeys = await makeFakeIdp();
});

describe('SamlBrokerLogoutService', () => {
  let idp: IdentityProvider;
  let sessions: Row[];
  let loginSessions: Row[];
  let pending: Row[];
  let messageIds: Row[];
  let federated: Row[];
  let prisma: any;
  let service: SamlBrokerLogoutService;

  const setup = (configOver: Record<string, unknown> = {}) => {
    idp = {
      id: 'idp-1',
      realmId: REALM.id,
      alias: 'okta',
      enabled: true,
      providerType: 'saml',
      samlConfig: {
        entityId: idpKeys.entityId,
        ssoUrl: 'https://idp.example.test/sso',
        sloUrl: IDP_SLO,
        signingCertificates: [idpKeys.certificatePem],
        ...configOver,
      },
    } as unknown as IdentityProvider;
    sessions = [];
    loginSessions = [];
    pending = [];
    messageIds = [];
    federated = [];
    const inIds = (row: Row, where: Row) =>
      Object.entries(where).every(([k, v]) => {
        if (v && typeof v === 'object' && 'in' in v)
          return v.in.includes(row[k]);
        if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not;
        if (v && typeof v === 'object' && 'lte' in v) return row[k] <= v.lte;
        return row[k] === v;
      });
    prisma = {
      identityProvider: {
        findFirst: jest.fn(async ({ where }: { where: Row }) =>
          where['id'] === idp.id &&
          where['realmId'] === idp.realmId &&
          (where['alias'] === undefined || where['alias'] === idp.alias)
            ? idp
            : null,
        ),
        findUnique: jest.fn(async ({ where }: { where: Row }) =>
          where['realmId_alias'].alias === idp.alias ? idp : null,
        ),
      },
      samlBrokerSession: {
        create: jest.fn(async ({ data }: { data: Row }) => {
          const row = {
            id: randomUUID(),
            loginSessionId: null,
            createdAt: new Date(),
            ...data,
          };
          sessions.push(row);
          return row;
        }),
        findUnique: jest.fn(async ({ where }: { where: Row }) => {
          const row = sessions.find(
            (s) => s['bindingHash'] === where['bindingHash'],
          );
          return row
            ? { ...row, identityProvider: { realmId: idp.realmId } }
            : null;
        }),
        findMany: jest.fn(async ({ where }: { where: Row }) => {
          if (where['loginSession']) {
            const ls = loginSessions.find(
              (l) =>
                l['tokenHash'] === where['loginSession'].tokenHash &&
                l['realmId'] === where['loginSession'].realmId,
            );
            return sessions
              .filter((s) => ls && s['loginSessionId'] === ls['id'])
              .map((s) => ({ ...s, identityProvider: idp }));
          }
          return sessions
            .filter((s) => inIds(s, where))
            .map((s) => ({
              ...s,
              loginSession:
                loginSessions.find((l) => l['id'] === s['loginSessionId']) ??
                null,
            }));
        }),
        updateMany: jest.fn(
          async ({ where, data }: { where: Row; data: Row }) => {
            const hit = sessions.filter((s) => inIds(s, where));
            hit.forEach((s) => Object.assign(s, data));
            return { count: hit.length };
          },
        ),
        deleteMany: jest.fn(async ({ where }: { where: Row }) => {
          const before = sessions.length;
          sessions = sessions.filter((s) => !inIds(s, where));
          return { count: before - sessions.length };
        }),
      },
      federatedIdentity: {
        findFirst: jest.fn(
          async ({ where }: { where: Row }) =>
            federated.find((f) => inIds(f, where)) ?? null,
        ),
      },
      loginSession: {
        findUnique: jest.fn(
          async ({ where }: { where: Row }) =>
            loginSessions.find((l) => l['tokenHash'] === where['tokenHash']) ??
            null,
        ),
        deleteMany: jest.fn(async ({ where }: { where: Row }) => {
          const before = loginSessions.length;
          loginSessions = loginSessions.filter((l) => !inIds(l, where));
          // Cascade.
          sessions = sessions.filter(
            (s) =>
              loginSessions.some((l) => l['id'] === s['loginSessionId']) ||
              s['loginSessionId'] === null,
          );
          return { count: before - loginSessions.length };
        }),
      },
      pendingAction: {
        create: jest.fn(async ({ data }: { data: Row }) => {
          const row = { id: randomUUID(), ...data };
          pending.push(row);
          return row;
        }),
        findUnique: jest.fn(
          async ({ where }: { where: Row }) =>
            pending.find((p) => p['tokenHash'] === where['tokenHash']) ?? null,
        ),
        deleteMany: jest.fn(async ({ where }: { where: Row }) => {
          const before = pending.length;
          pending = pending.filter((p) => p['id'] !== where['id']);
          return { count: before - pending.length };
        }),
      },
      samlBrokerAssertionId: {
        create: jest.fn(async ({ data }: { data: Row }) => {
          if (
            messageIds.some((m) => m['assertionId'] === data['assertionId'])
          ) {
            throw Object.assign(new Error('unique'), { code: 'P2002' });
          }
          messageIds.push(data);
          return data;
        }),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
    };
    service = new SamlBrokerLogoutService(
      prisma,
      {
        generateSecret: (n = 32) =>
          Buffer.from(
            Array.from({ length: n }, () => Math.floor(Math.random() * 256)),
          ).toString('hex'),
        sha256,
      } as any,
      {
        activeSigningKey: jest.fn(async () => ({
          kid: 'k',
          algorithm: 'RS256',
          publicKey: realmKeys.publicKey,
          privateKey: realmKeys.privateKey,
          createdAt: new Date(),
        })),
      } as any,
      { isLeader: () => true } as any,
    );
  };

  beforeEach(() => {
    process.env['BASE_URL'] = BASE_URL;
    setup();
  });
  afterEach(() => {
    delete process.env['BASE_URL'];
  });

  /** A user signed in through the IdP: an SSO session with its upstream row. */
  function signedIn(
    over: Row = {},
    token = randomUUID(),
  ): { token: string; loginSessionId: string } {
    const loginSessionId = randomUUID();
    loginSessions.push({
      id: loginSessionId,
      realmId: REALM.id,
      userId: 'user-1',
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    sessions.push({
      id: randomUUID(),
      identityProviderId: idp.id,
      loginSessionId,
      bindingHash: null,
      externalUserId: 'ext-1',
      nameId: 'jane',
      nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
      nameQualifier: null,
      spNameQualifier: null,
      sessionIndex: '_s1',
      expiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      ...over,
    });
    return { token, loginSessionId };
  }

  const upstream = (): UpstreamSamlSession => ({
    identityProviderId: idp.id,
    alias: 'okta',
    nameId: 'jane',
    nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
    nameQualifier: null,
    spNameQualifier: null,
    sessionIndex: '_s1',
  });

  describe('sign-in', () => {
    it('keeps the IdP session bound to the browser, then attaches it to the SSO session of the linked user', async () => {
      const res = fakeRes();
      await service.recordSignIn(REALM, idp, 'ext-1', upstream(), res);
      expect(sessions).toHaveLength(1);
      const binding = res.cookies[SAML_BROKER_SESSION_COOKIE];
      expect(sessions[0]['bindingHash']).toBe(sha256(binding));
      expect(res.cookie).toHaveBeenCalledWith(
        SAML_BROKER_SESSION_COOKIE,
        binding,
        expect.objectContaining({ httpOnly: true, path: '/realms/acme' }),
      );

      federated.push({
        userId: 'user-1',
        identityProviderId: idp.id,
        externalUserId: 'ext-1',
      });
      loginSessions.push({
        id: 'ls-1',
        realmId: REALM.id,
        userId: 'user-1',
        tokenHash: sha256('tok'),
        expiresAt: new Date(Date.now() + 7200_000),
      });
      // The same response that recorded it may create the session.
      await service.attachToSession(
        REALM,
        'user-1',
        'tok',
        { cookies: {} } as any,
        res,
      );
      expect(sessions[0]).toMatchObject({
        loginSessionId: 'ls-1',
        bindingHash: null,
      });
      expect(res.cleared).toContain(SAML_BROKER_SESSION_COOKIE);
    });

    it('drops it when the session is another user’s', async () => {
      const res = fakeRes();
      await service.recordSignIn(REALM, idp, 'ext-1', upstream(), res);
      const binding = res.cookies[SAML_BROKER_SESSION_COOKIE];
      loginSessions.push({
        id: 'ls-2',
        realmId: REALM.id,
        userId: 'user-2',
        tokenHash: sha256('tok'),
      });
      await service.attachToSession(
        REALM,
        'user-2',
        'tok',
        { cookies: { [SAML_BROKER_SESSION_COOKIE]: binding } } as any,
        fakeRes(),
      );
      expect(sessions).toHaveLength(0);
    });

    it('does nothing without the binding cookie', async () => {
      await service.attachToSession(
        REALM,
        'user-1',
        'tok',
        { cookies: {} } as any,
        fakeRes(),
      );
      expect(prisma.samlBrokerSession.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('logout started at Idenplane (SP-initiated)', () => {
    it('finds the IdP session of an SSO session, only while the provider has an SLO URL', async () => {
      const { token } = signedIn();
      expect(await service.upstreamOf(REALM, token)).toEqual(upstream());
      expect(await service.upstreamOf(REALM, 'other')).toBeNull();
      (idp.samlConfig as Row)['sloUrl'] = null;
      expect(await service.upstreamOf(REALM, token)).toBeNull();
    });

    async function sendRequest(configOver: Record<string, unknown> = {}) {
      setup(configOver);
      const res = fakeRes();
      const sent = await service.startLogout(
        REALM,
        upstream(),
        '/realms/acme/account/signed-out',
        res,
      );
      expect(sent).toBe(true);
      return res;
    }

    it('Redirect binding: a LogoutRequest signed with the realm key, with the NameID and SessionIndex', async () => {
      const res = await sendRequest();
      const url = new URL(res.location);
      expect(`${url.origin}${url.pathname}`).toBe(IDP_SLO);
      const query = parseRedirectQuery(url.search.slice(1));
      expect(() =>
        verifyRedirectSignature(query, spVerificationKey(realmKeys.publicKey)),
      ).not.toThrow();
      const xml = inflateRawSync(
        Buffer.from(url.searchParams.get('SAMLRequest')!, 'base64'),
      ).toString();
      const request = readLogoutRequest(parseStrictXml(xml).documentElement);
      expect(request).toMatchObject({
        issuer: SP_ENTITY,
        destination: IDP_SLO,
        nameId: 'jane',
        nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
        sessionIndexes: ['_s1'],
      });
      const relay = url.searchParams.get('RelayState')!;
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        type: SAML_BROKER_LOGOUT_TYPE,
        tokenHash: sha256(relay),
      });
      expect(pending[0]['data'].requestId).toBe(request.id);
    });

    it('POST binding: an enveloped-signed LogoutRequest in an auto-submitted form', async () => {
      const res = await sendRequest({ sloBinding: 'post' });
      expect(res.body).toContain(`action="${IDP_SLO}"`);
      const xml = Buffer.from(
        /name="SAMLRequest" value="([^"]+)"/.exec(res.body)![1],
        'base64',
      ).toString();
      const root = parseStrictXml(xml).documentElement;
      expect(() =>
        verifySignedRoot(xml, root, spVerificationKey(realmKeys.publicKey), {
          unsigned: 'unsigned',
          failed: 'failed',
        }),
      ).not.toThrow();
      expect(res.headers['Content-Security-Policy']).toMatch(
        /form-action https:\/\/idp\.example\.test/,
      );
    });

    it('sends nothing when the provider has no SLO URL any more', async () => {
      setup({ sloUrl: null });
      expect(
        await service.startLogout(REALM, upstream(), '/x', fakeRes()),
      ).toBe(false);
      expect(pending).toHaveLength(0);
    });

    /** The IdP's answer to the request just sent. */
    function idpAnswer(
      res: any,
      over: {
        status?: string;
        inResponseTo?: string;
        key?: string;
        destination?: string;
      } = {},
    ): SamlInboundLogout {
      const url = new URL(res.location);
      const xml = inflateRawSync(
        Buffer.from(url.searchParams.get('SAMLRequest')!, 'base64'),
      ).toString();
      const request = readLogoutRequest(parseStrictXml(xml).documentElement);
      const answer = buildLogoutResponse({
        id: newId(),
        issueInstant: new Date(),
        issuer: idpKeys.entityId,
        destination: over.destination ?? SP_SLO,
        inResponseTo: over.inResponseTo ?? request.id,
        statusCode: over.status ?? STATUS_SUCCESS,
      });
      const back = new URL(
        redirectBindingUrl({
          url: SP_SLO,
          parameter: 'SAMLResponse',
          xml: answer,
          relayState: url.searchParams.get('RelayState'),
          privateKeyPem: over.key ?? idpKeys.privateKeyPem,
        }),
      );
      return {
        binding: 'redirect',
        query: parseRedirectQuery(back.search.slice(1)),
      };
    }

    it('takes the IdP’s LogoutResponse once, and sends the browser on', async () => {
      const res = await sendRequest();
      const inbound = idpAnswer(res);
      const done = fakeRes();
      await service.handle(REALM, 'okta', inbound, {} as any, done);
      expect(done.status).toBe(303);
      expect(done.location).toBe('/realms/acme/account/signed-out');
      expect(pending).toHaveLength(0);
      await expect(
        service.handle(REALM, 'okta', inbound, {} as any, fakeRes()),
      ).rejects.toThrow(BadRequestException);
    });

    it('still sends the browser on when the answer is not valid (the session has already ended)', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      for (const over of [
        { key: otherKeys.privateKeyPem },
        { inResponseTo: '_another' },
        { destination: 'https://elsewhere.example/slo' },
      ]) {
        const res = await sendRequest();
        const done = fakeRes();
        await service.handle(
          REALM,
          'okta',
          idpAnswer(res, over),
          {} as any,
          done,
        );
        expect(done.location).toBe('/realms/acme/account/signed-out');
      }
      expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(
        /signature is not valid[\s\S]*InResponseTo[\s\S]*Destination/,
      );
      warn.mockRestore();
    });

    it('refuses an unknown RelayState', async () => {
      const res = await sendRequest();
      const inbound = idpAnswer(res) as any;
      inbound.query.relayState = 'f'.repeat(64);
      await expect(
        service.handle(REALM, 'okta', inbound, {} as any, fakeRes()),
      ).rejects.toThrow(/expired or was already completed/);
    });
  });

  describe('logout started at the IdP (IdP-initiated)', () => {
    function idpRequest(
      over: {
        nameId?: string;
        sessionIndex?: string | null;
        key?: string;
        destination?: string;
        issuer?: string;
        issueInstant?: Date;
        id?: string;
      } = {},
      binding: 'redirect' | 'post' = 'redirect',
      signed = true,
    ): SamlInboundLogout {
      const id = over.id ?? newId();
      const xml = buildLogoutRequest({
        id,
        issueInstant: over.issueInstant ?? new Date(),
        issuer: over.issuer ?? idpKeys.entityId,
        destination: over.destination ?? SP_SLO,
        nameId: over.nameId ?? 'jane',
        nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
        sessionIndex:
          over.sessionIndex === undefined ? '_s1' : over.sessionIndex,
      });
      if (binding === 'post') {
        const body = signed
          ? signEnveloped(xml, id, over.key ?? idpKeys.privateKeyPem)
          : xml;
        return {
          binding: 'post',
          samlRequest: Buffer.from(body).toString('base64'),
          relayState: 'idp-relay',
        };
      }
      const url = new URL(
        redirectBindingUrl({
          url: SP_SLO,
          parameter: 'SAMLRequest',
          xml,
          relayState: 'idp-relay',
          privateKeyPem: signed ? (over.key ?? idpKeys.privateKeyPem) : null,
        }),
      );
      return {
        binding: 'redirect',
        query: parseRedirectQuery(url.search.slice(1)),
      };
    }

    it.each(['redirect', 'post'] as const)(
      '%s binding: ends the matching sessions and answers with a signed Success',
      async (binding) => {
        const mine = signedIn();
        signedIn(); // another browser, same IdP session
        signedIn({ nameId: 'someone-else' });
        const res = fakeRes();
        await service.handle(
          REALM,
          'okta',
          idpRequest({}, binding),
          { cookies: { [SESSION_COOKIE]: mine.token } } as any,
          res,
        );
        expect(loginSessions.map((l) => l['id'])).toHaveLength(1);
        expect(res.cleared).toContain(SESSION_COOKIE);

        const url = new URL(res.location);
        expect(`${url.origin}${url.pathname}`).toBe(IDP_SLO);
        expect(url.searchParams.get('RelayState')).toBe('idp-relay');
        const query = parseRedirectQuery(url.search.slice(1));
        expect(() =>
          verifyRedirectSignature(
            query,
            spVerificationKey(realmKeys.publicKey),
          ),
        ).not.toThrow();
        const xml = inflateRawSync(
          Buffer.from(url.searchParams.get('SAMLResponse')!, 'base64'),
        ).toString();
        expect(
          readLogoutResponse(parseStrictXml(xml).documentElement),
        ).toMatchObject({
          issuer: SP_ENTITY,
          destination: IDP_SLO,
          statusCode: STATUS_SUCCESS,
        });
      },
    );

    it('answers in the POST binding when the provider uses it', async () => {
      setup({ sloBinding: 'post' });
      signedIn();
      const res = fakeRes();
      await service.handle(
        REALM,
        'okta',
        idpRequest(),
        { cookies: {} } as any,
        res,
      );
      expect(res.body).toContain(`action="${IDP_SLO}"`);
      expect(res.body).toContain('name="SAMLResponse"');
    });

    it('ends only the sessions of the SessionIndex it names', async () => {
      signedIn({ sessionIndex: '_s1' });
      signedIn({ sessionIndex: '_s2' });
      await service.handle(
        REALM,
        'okta',
        idpRequest(),
        { cookies: {} } as any,
        fakeRes(),
      );
      expect(loginSessions).toHaveLength(1);
      // Without a SessionIndex: every session of the NameID.
      await service.handle(
        REALM,
        'okta',
        idpRequest({ sessionIndex: null }),
        { cookies: {} } as any,
        fakeRes(),
      );
      expect(loginSessions).toHaveLength(0);
    });

    const refusals: [string, () => SamlInboundLogout, RegExp][] = [
      [
        'an unsigned request (Redirect)',
        () => idpRequest({}, 'redirect', false),
        /not signed/,
      ],
      [
        'an unsigned request (POST)',
        () => idpRequest({}, 'post', false),
        /not signed/,
      ],
      [
        'a request signed by another key',
        () => idpRequest({ key: otherKeys.privateKeyPem }),
        /signature is not valid/,
      ],
      [
        'another issuer',
        () => idpRequest({ issuer: 'https://evil.example' }),
        /not from this identity provider/,
      ],
      [
        'another destination',
        () =>
          idpRequest({
            destination:
              'https://iam.example.com/realms/acme/broker/other/saml/slo',
          }),
        /not for this service provider/,
      ],
      [
        'an old request',
        () => idpRequest({ issueInstant: new Date(Date.now() - 3600_000) }),
        /expired or is not yet valid/,
      ],
    ];
    it.each(refusals)(
      'refuses %s and ends nothing',
      async (_name, make, message) => {
        signedIn();
        await expect(
          service.handle(
            REALM,
            'okta',
            make(),
            { cookies: {} } as any,
            fakeRes(),
          ),
        ).rejects.toThrow(message);
        expect(loginSessions).toHaveLength(1);
      },
    );

    it('refuses a replayed request', async () => {
      const inbound = idpRequest({ id: '_replayed' });
      await service.handle(
        REALM,
        'okta',
        inbound,
        { cookies: {} } as any,
        fakeRes(),
      );
      await expect(
        service.handle(
          REALM,
          'okta',
          inbound,
          { cookies: {} } as any,
          fakeRes(),
        ),
      ).rejects.toThrow(/already used/);
    });

    it('refuses a provider without an SLO URL, and an unknown provider', async () => {
      setup({ sloUrl: null });
      await expect(
        service.handle(
          REALM,
          'okta',
          idpRequest(),
          { cookies: {} } as any,
          fakeRes(),
        ),
      ).rejects.toThrow(/not set up/);
      await expect(
        service.handle(
          REALM,
          'nope',
          idpRequest(),
          { cookies: {} } as any,
          fakeRes(),
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('refuses both or neither of SAMLRequest and SAMLResponse', async () => {
      await expect(
        service.handle(
          REALM,
          'okta',
          { binding: 'post' },
          {} as any,
          fakeRes(),
        ),
      ).rejects.toThrow(/exactly one/);
    });
  });
});

describe('decodeLogoutMessage', () => {
  it('refuses what is not base64, and what inflates past the cap', () => {
    expect(() => decodeLogoutMessage('*not*', 'post')).toThrow(/not base64/);
    const bomb = deflateRawSync(Buffer.alloc(300 * 1024, 0x20)).toString(
      'base64',
    );
    expect(() => decodeLogoutMessage(bomb, 'redirect')).toThrow(/too large/);
  });
});
