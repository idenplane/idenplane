import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Realm, SamlServiceProvider } from '@prisma/client';
import {
  SamlLogoutService,
  SAML_LOGOUT_COOKIE,
} from './saml-logout.service.js';
import { SamlIdpService } from './saml-idp.service.js';
import {
  STATUS_REQUESTER,
  STATUS_SUCCESS,
  buildLogoutRequest,
  buildLogoutResponse,
  readLogoutRequest,
  readLogoutResponse,
  redirectBindingUrl,
  signEnveloped,
} from './saml-messages.js';
import { parseRedirectQuery, parseStrictXml } from './saml-request-verifier.js';
import { makeFakeIdp } from '../broker/saml/__mocks__/fake-saml-idp.js';

/**
 * Single Logout against an in-memory store: the run (pending action), the
 * login session with its participants, and the replay table.
 */
describe('SamlLogoutService', () => {
  const BASE = 'https://auth.example.test';
  const realm = { id: 'realm-1', name: 'r' } as Realm;
  const SLO = `${BASE}/realms/r/protocol/saml`;
  const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

  const idpKey = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  let spA: SamlServiceProvider;
  let spB: SamlServiceProvider;
  let spKeys: { a: string; b: string };
  let store: {
    actions: Map<
      string,
      {
        id: string;
        tokenHash: string;
        type: string;
        data: any;
        expiresAt: Date;
      }
    >;
    sessions: Map<string, any>;
    requestIds: Set<string>;
  };
  let service: SamlLogoutService;
  let res: {
    cookie: jest.Mock;
    clearCookie: jest.Mock;
    redirect: jest.Mock;
    setHeader: jest.Mock;
    type: jest.Mock;
    send: jest.Mock;
  };

  beforeAll(async () => {
    process.env['BASE_URL'] = BASE;
    const a = await makeFakeIdp('https://a.example.test/metadata');
    const b = await makeFakeIdp('https://b.example.test/metadata');
    spKeys = { a: a.privateKeyPem, b: b.privateKeyPem };
    const sp = (id: string, entityId: string, cert: string, sloUrl: string) =>
      ({
        id,
        realmId: realm.id,
        entityId,
        name: id,
        enabled: true,
        acsUrl: `${entityId}/acs`,
        sloUrl,
        sloBinding: 'redirect',
        frontchannelLogout: true,
        signatureAlgorithm: 'rsa-sha256',
        certificate: cert,
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        signAssertions: true,
        signResponses: true,
        attributeStatements: {},
        validRedirectUris: [],
        idpInitiatedSsoEnabled: false,
        idpInitiatedSsoUrlName: null,
        idpInitiatedSsoRelayState: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }) as SamlServiceProvider;
    spA = sp(
      'sp-a',
      a.entityId,
      a.certificatePem,
      'https://a.example.test/slo',
    );
    spB = sp(
      'sp-b',
      b.entityId,
      b.certificatePem,
      'https://b.example.test/slo',
    );
  });

  afterAll(() => {
    delete process.env['BASE_URL'];
  });

  beforeEach(() => {
    store = { actions: new Map(), sessions: new Map(), requestIds: new Set() };
    const sps = () => [spA, spB];
    const prisma = {
      samlServiceProvider: {
        findUnique: jest.fn(
          ({ where }: any) =>
            sps().find((s) => s.entityId === where.realmId_entityId.entityId) ??
            null,
        ),
        findFirst: jest.fn(
          ({ where }: any) => sps().find((s) => s.id === where.id) ?? null,
        ),
      },
      samlRequestId: {
        create: jest.fn(({ data }: any) => {
          const k = `${data.spId}|${data.requestId}`;
          if (store.requestIds.has(k)) {
            throw Object.assign(new Error('unique'), { code: 'P2002' });
          }
          store.requestIds.add(k);
        }),
        updateMany: jest.fn(() => ({ count: 0 })),
      },
      pendingAction: {
        create: jest.fn(({ data }: any) => {
          const row = { id: randomBytes(4).toString('hex'), ...data };
          store.actions.set(row.id, row);
          return row;
        }),
        findUnique: jest.fn(
          ({ where }: any) =>
            [...store.actions.values()].find(
              (r) => r.tokenHash === where.tokenHash,
            ) ?? null,
        ),
        updateMany: jest.fn(({ where, data }: any) => {
          const row = store.actions.get(where.id);
          if (!row || row.data.step !== where.data.equals) return { count: 0 };
          row.data = JSON.parse(JSON.stringify(data.data));
          return { count: 1 };
        }),
        deleteMany: jest.fn(({ where }: any) => {
          store.actions.delete(where.id);
          return { count: 1 };
        }),
      },
      loginSession: {
        findUnique: jest.fn(
          ({ where }: any) => store.sessions.get(where.tokenHash) ?? null,
        ),
        deleteMany: jest.fn(({ where }: any) => {
          for (const [k, v] of store.sessions)
            if (v.id === where.id) store.sessions.delete(k);
          return { count: 1 };
        }),
      },
      samlSessionParticipant: {
        findUnique: jest.fn(),
        upsert: jest.fn(),
        count: jest.fn(),
      },
    };
    const crypto = {
      sha256,
      generateSecret: (n = 32) => randomBytes(n).toString('hex'),
    };
    const lookups = {
      activeSigningKey: jest.fn().mockResolvedValue({
        kid: 'k',
        algorithm: 'RS256',
        publicKey: idpKey.publicKey,
        privateKey: idpKey.privateKey,
      }),
    };
    const idp = new SamlIdpService(
      lookups as any,
      prisma as any,
      crypto as any,
      { isLeader: () => true } as any,
    );
    service = new SamlLogoutService(
      prisma as any,
      crypto as any,
      lookups as any,
      idp,
    );
    res = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
      setHeader: jest.fn(),
      type: jest.fn().mockReturnThis(),
      send: jest.fn(),
    };
  });

  /** A browser session signed in to both service providers. */
  const signedIn = () => {
    const token = 'session-token';
    store.sessions.set(sha256(token), {
      id: 'ls-1',
      realmId: realm.id,
      samlParticipants: [
        {
          spId: 'sp-a',
          sp: spA,
          nameId: 'jane@example.test',
          nameIdFormat: spA.nameIdFormat,
          sessionIndex: '_sa',
          createdAt: new Date(1),
        },
        {
          spId: 'sp-b',
          sp: spB,
          nameId: 'jane@example.test',
          nameIdFormat: spB.nameIdFormat,
          sessionIndex: '_sb',
          createdAt: new Date(2),
        },
      ],
    });
    return token;
  };

  const logoutRequestFromA = (
    over: Partial<Parameters<typeof buildLogoutRequest>[0]> = {},
  ) =>
    buildLogoutRequest({
      id: `_${randomBytes(8).toString('hex')}`,
      issueInstant: new Date(),
      issuer: spA.entityId,
      destination: SLO,
      nameId: 'jane@example.test',
      nameIdFormat: spA.nameIdFormat,
      sessionIndex: '_sa',
      ...over,
    });

  /** The SP's LogoutRequest, HTTP-Redirect, signed with `key`. */
  const redirectInbound = (
    xml: string,
    key: string | null,
    relayState = 'sp-relay',
  ) => ({
    binding: 'redirect' as const,
    query: parseRedirectQuery(
      redirectBindingUrl({
        url: SLO,
        parameter: (xml.includes('LogoutResponse')
          ? 'SAMLResponse'
          : 'SAMLRequest') as 'SAMLRequest' | 'SAMLResponse',
        xml,
        relayState,
        privateKeyPem: key,
      }).split('?')[1],
    ),
  });

  const lastRedirect = () => res.redirect.mock.calls.at(-1)?.[1] as string;
  const messageOf = (url: string, param: string) => {
    const q = new URL(url).searchParams;
    return parseStrictXml(
      inflateRawSync(Buffer.from(q.get(param)!, 'base64')).toString(),
    ).documentElement;
  };

  it('runs an SP-initiated logout: ends the session, logs out the other SP, answers the first', async () => {
    const session = signedIn();
    const request = logoutRequestFromA();
    const run = await service.receiveLogoutRequest(
      realm,
      redirectInbound(request, spKeys.a),
      res as any,
    );
    expect(res.cookie).toHaveBeenCalledWith(
      SAML_LOGOUT_COOKIE,
      run.binding,
      expect.objectContaining({ httpOnly: true, sameSite: 'lax' }),
    );

    // 1. The session ends; SP B gets a signed LogoutRequest.
    await service.advance(
      realm,
      run.token,
      { IDENPLANE_SESSION: session },
      res as any,
      run.binding,
    );
    expect(store.sessions.size).toBe(0);
    const toB = lastRedirect();
    expect(toB.startsWith('https://b.example.test/slo?SAMLRequest=')).toBe(
      true,
    );
    expect(new URL(toB).searchParams.get('RelayState')).toBe(run.token);
    expect(new URL(toB).searchParams.get('Signature')).toBeTruthy();
    const sentToB = readLogoutRequest(messageOf(toB, 'SAMLRequest'));
    expect(sentToB).toEqual(
      expect.objectContaining({
        issuer: `${BASE}/realms/r`,
        destination: 'https://b.example.test/slo',
        nameId: 'jane@example.test',
        sessionIndexes: ['_sb'],
      }),
    );

    // 2. SP B answers; the run is over and SP A gets its LogoutResponse.
    const fromB = buildLogoutResponse({
      id: '_rb',
      issueInstant: new Date(),
      issuer: spB.entityId,
      destination: SLO,
      inResponseTo: sentToB.id,
      statusCode: STATUS_SUCCESS,
    });
    const back = await service.receiveLogoutResponse(
      realm,
      redirectInbound(fromB, spKeys.b, run.token),
    );
    expect(back.token).toBe(run.token);
    await service.advance(
      realm,
      run.token,
      { [SAML_LOGOUT_COOKIE]: run.binding },
      res as any,
    );
    const toA = lastRedirect();
    expect(toA.startsWith('https://a.example.test/slo?SAMLResponse=')).toBe(
      true,
    );
    expect(new URL(toA).searchParams.get('RelayState')).toBe('sp-relay');
    const answer = readLogoutResponse(messageOf(toA, 'SAMLResponse'));
    expect(answer.inResponseTo).toBe(
      readLogoutRequest(parseStrictXml(request).documentElement).id,
    );
    expect(answer.statusCode).toBe(STATUS_SUCCESS);
    expect(answer.subStatusCode).toBeNull();
    expect(store.actions.size).toBe(0);
  });

  it('accepts an HTTP-POST LogoutRequest with an enveloped signature', async () => {
    const xml = logoutRequestFromA();
    const id = readLogoutRequest(parseStrictXml(xml).documentElement).id;
    const run = await service.receiveLogoutRequest(
      realm,
      {
        binding: 'post',
        samlRequest: Buffer.from(signEnveloped(xml, id, spKeys.a)).toString(
          'base64',
        ),
      },
      res as any,
    );
    expect(run.token).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    [
      'an unknown service provider',
      () => logoutRequestFromA({ issuer: 'https://evil.example.test' }),
      'a',
      'Unknown or disabled',
    ],
    [
      'a signature by another key',
      () => logoutRequestFromA(),
      'b',
      'LogoutRequest signature validation failed',
    ],
    [
      'no signature from an SP with a certificate',
      () => logoutRequestFromA(),
      null,
      'LogoutRequest is not signed',
    ],
    [
      'a wrong Destination',
      () =>
        logoutRequestFromA({ destination: 'https://other.example.test/slo' }),
      'a',
      'Destination does not match',
    ],
    [
      'an old IssueInstant',
      () =>
        logoutRequestFromA({ issueInstant: new Date(Date.now() - 3_600_000) }),
      'a',
      'expired',
    ],
  ])('refuses a LogoutRequest with %s', async (_what, xml, signer, message) => {
    const key = signer === 'a' ? spKeys.a : signer === 'b' ? spKeys.b : null;
    await expect(
      service.receiveLogoutRequest(
        realm,
        redirectInbound(xml(), key),
        res as any,
      ),
    ).rejects.toThrow(message);
    expect(store.actions.size).toBe(0);
  });

  it('refuses a replayed LogoutRequest', async () => {
    const xml = logoutRequestFromA();
    await service.receiveLogoutRequest(
      realm,
      redirectInbound(xml, spKeys.a),
      res as any,
    );
    await expect(
      service.receiveLogoutRequest(
        realm,
        redirectInbound(xml, spKeys.a),
        res as any,
      ),
    ).rejects.toThrow('LogoutRequest has already been used');
  });

  it('keeps the session and answers Requester when the request names someone else', async () => {
    const session = signedIn();
    const run = await service.receiveLogoutRequest(
      realm,
      redirectInbound(
        logoutRequestFromA({ nameId: 'mallory@example.test' }),
        spKeys.a,
      ),
      res as any,
    );
    await service.advance(
      realm,
      run.token,
      { IDENPLANE_SESSION: session },
      res as any,
      run.binding,
    );
    expect(store.sessions.size).toBe(1);
    const answer = readLogoutResponse(
      messageOf(lastRedirect(), 'SAMLResponse'),
    );
    expect(answer.statusCode).toBe(STATUS_REQUESTER);
  });

  it('only moves on in the browser it started in', async () => {
    const run = await service.receiveLogoutRequest(
      realm,
      redirectInbound(logoutRequestFromA(), spKeys.a),
      res as any,
    );
    await expect(
      service.advance(
        realm,
        run.token,
        { [SAML_LOGOUT_COOKIE]: 'other' },
        res as any,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.advance(realm, 'f'.repeat(64), {}, res as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('LogoutResponse', () => {
    /** An IdP-initiated run that has sent SP A's LogoutRequest. */
    const waitingForA = async () => {
      const session = signedIn();
      const run = (await service.startIdpInitiated(
        realm,
        session,
        res as any,
      ))!;
      await service.advance(
        realm,
        run.token,
        { IDENPLANE_SESSION: session },
        res as any,
        run.binding,
      );
      const sent = readLogoutRequest(messageOf(lastRedirect(), 'SAMLRequest'));
      return { run, sent };
    };
    const responseFromA = (
      inResponseTo: string,
      over: Record<string, string> = {},
    ) =>
      buildLogoutResponse({
        id: `_${randomBytes(8).toString('hex')}`,
        issueInstant: new Date(),
        issuer: spA.entityId,
        destination: SLO,
        inResponseTo,
        statusCode: STATUS_SUCCESS,
        ...over,
      });

    it('logs every participant out in turn after an IdP-initiated logout, then signs out', async () => {
      const { run, sent } = await waitingForA();
      expect(sent.sessionIndexes).toEqual(['_sa']);
      await service.receiveLogoutResponse(
        realm,
        redirectInbound(responseFromA(sent.id), spKeys.a, run.token),
      );
      await service.advance(
        realm,
        run.token,
        { [SAML_LOGOUT_COOKIE]: run.binding },
        res as any,
      );
      const toB = readLogoutRequest(messageOf(lastRedirect(), 'SAMLRequest'));
      expect(toB.sessionIndexes).toEqual(['_sb']);
      await service.receiveLogoutResponse(
        realm,
        redirectInbound(
          buildLogoutResponse({
            id: '_x',
            issueInstant: new Date(),
            issuer: spB.entityId,
            destination: SLO,
            inResponseTo: toB.id,
            statusCode: STATUS_SUCCESS,
          }),
          spKeys.b,
          run.token,
        ),
      );
      await service.advance(
        realm,
        run.token,
        { [SAML_LOGOUT_COOKIE]: run.binding },
        res as any,
      );
      expect(lastRedirect()).toBe('/realms/r/login?signedOut=1');
      expect(store.actions.size).toBe(0);
    });

    it.each([
      [
        'answers another request',
        (id: string) => responseFromA('_other'),
        'a',
        'does not answer this logout',
      ],
      [
        'comes from another provider',
        (id: string) => responseFromA(id, { issuer: spB.entityId }),
        'b',
        'Unexpected LogoutResponse issuer',
      ],
      [
        'is signed by another key',
        (id: string) => responseFromA(id),
        'b',
        'LogoutResponse signature validation failed',
      ],
      [
        'names another Destination',
        (id: string) =>
          responseFromA(id, { destination: 'https://x.example.test' }),
        'a',
        'Destination does not match',
      ],
    ])('refuses one that %s', async (_what, xml, signer, message) => {
      const { run, sent } = await waitingForA();
      await expect(
        service.receiveLogoutResponse(
          realm,
          redirectInbound(
            xml(sent.id),
            signer === 'a' ? spKeys.a : spKeys.b,
            run.token,
          ),
        ),
      ).rejects.toThrow(message);
    });

    it('takes an answer once', async () => {
      const { run, sent } = await waitingForA();
      const inbound = redirectInbound(
        responseFromA(sent.id),
        spKeys.a,
        run.token,
      );
      await service.receiveLogoutResponse(realm, inbound);
      await expect(
        service.receiveLogoutResponse(realm, inbound),
      ).rejects.toThrow('expired or was already completed');
    });

    it('refuses one for no logout in progress', async () => {
      await expect(
        service.receiveLogoutResponse(
          realm,
          redirectInbound(responseFromA('_x'), spKeys.a, 'f'.repeat(64)),
        ),
      ).rejects.toThrow('expired or was already completed');
    });
  });

  it('sends nothing for a browser without a session', async () => {
    expect(
      await service.startIdpInitiated(realm, undefined, res as any),
    ).toBeNull();
  });
});
