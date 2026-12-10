import { createHmac } from 'node:crypto';
import {
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
} from 'jose';
import type { Realm } from '@prisma/client';
import { ClientJwksService } from '../client-auth/client-jwks.service.js';
import { RequestObjectService } from './request-object.service.js';
import { PushedAuthorizationController } from './par.controller.js';
import { AuthorizationRequestError } from './oauth.service.js';
import { ClientAuthError } from '../client-auth/client-authenticator.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import { DpopService } from '../dpop/dpop.service.js';

const PAR_URL =
  'https://id.example.com/realms/acme/protocol/openid-connect/ext/par/request';

/** A DPoP key and a function signing proofs with it. */
async function dpopKey() {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk: JWK = await exportJWK(publicKey);
  return {
    jkt: await calculateJwkThumbprint(jwk),
    proof: (claims: Record<string, unknown> = {}) =>
      new SignJWT({
        jti: `jti-${Math.random()}`,
        htm: 'POST',
        htu: PAR_URL,
        iat: Math.floor(Date.now() / 1000),
        ...claims,
      })
        .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk })
        .sign(privateKey),
  };
}

describe('PushedAuthorizationController', () => {
  const realm = { id: 'realm-1', name: 'acme' } as Realm;
  const client = {
    id: 'db-1',
    clientId: 'app',
    realmId: 'realm-1',
    grantTypes: ['authorization_code'],
  };
  let oauth: { validateAuthRequest: jest.Mock; checkTargets: jest.Mock };
  let par: { push: jest.Mock };
  let authenticator: { authenticate: jest.Mock };
  let controller: PushedAuthorizationController;
  let res: { set: jest.Mock; status: jest.Mock; json: jest.Mock };
  let replay: { claimDpopProof: jest.Mock };
  let dpop: DpopService;
  const savedBaseUrl = process.env['BASE_URL'];

  beforeAll(() => {
    process.env['BASE_URL'] = 'https://id.example.com';
  });
  afterAll(() => {
    if (savedBaseUrl === undefined) delete process.env['BASE_URL'];
    else process.env['BASE_URL'] = savedBaseUrl;
  });

  const body = {
    client_id: 'app',
    client_secret: 'secret',
    response_type: 'code',
    redirect_uri: 'https://app.example/cb',
    scope: 'openid',
    state: 's1',
  };
  const push = (
    b: Record<string, unknown>,
    headers: Record<string, string> = {},
    r: Realm = realm,
  ) =>
    controller.push(r, b, { method: 'POST', headers } as never, res as never);

  beforeEach(() => {
    oauth = {
      validateAuthRequest: jest.fn().mockResolvedValue(client),
      checkTargets: jest.fn().mockResolvedValue({ resources: [] }),
    };
    par = {
      push: jest.fn().mockResolvedValue({
        request_uri: 'urn:ietf:params:oauth:request_uri:abc',
        expires_in: 60,
      }),
    };
    authenticator = {
      authenticate: jest.fn().mockResolvedValue({ client, clientId: 'app' }),
    };
    res = {
      set: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    replay = { claimDpopProof: jest.fn().mockResolvedValue(true) };
    dpop = new DpopService(
      replay as never,
      {
        hmac: (purpose: string, data: string) =>
          createHmac('sha256', `key:${purpose}`).update(data).digest('hex'),
      } as never,
    );
    controller = new PushedAuthorizationController(
      oauth as never,
      par as never,
      authenticator as never,
      { fromRequest: () => null } as never,
      dpop,
      new RequestObjectService({} as never, new ClientJwksService()),
    );
  });

  it('stores the validated request, without the client credentials', async () => {
    const result = await push(body);

    expect(result).toEqual({
      request_uri: 'urn:ietf:params:oauth:request_uri:abc',
      expires_in: 60,
    });
    const stored = {
      client_id: 'app',
      response_type: 'code',
      redirect_uri: 'https://app.example/cb',
      scope: 'openid',
      state: 's1',
    };
    expect(oauth.validateAuthRequest).toHaveBeenCalledWith(realm, stored);
    expect(oauth.checkTargets).toHaveBeenCalledWith(realm, client, stored);
    expect(par.push).toHaveBeenCalledWith(realm, 'app', stored, false);
    expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('authenticates the client as the token endpoint does', async () => {
    await push(body, { authorization: 'Basic eDp5' });

    const input = authenticator.authenticate.mock.calls[0][0];
    expect(input).toEqual(
      expect.objectContaining({
        realm,
        body,
        authorization: 'Basic eDp5',
        clientCert: null,
      }),
    );
    // A client without the code grant is unauthorized_client.
    expect(() =>
      input.beforeCredentialCheck({ grantTypes: ['client_credentials'] }),
    ).toThrow(OAuthTokenError);
  });

  it('takes the client_id from the authentication (Basic, assertion)', async () => {
    const withoutId: Record<string, unknown> = { ...body };
    delete withoutId['client_id'];
    await push(withoutId);

    expect(par.push).toHaveBeenCalledWith(
      realm,
      'app',
      expect.objectContaining({ client_id: 'app' }),
      false,
    );
  });

  it('answers invalid_client as JSON, with WWW-Authenticate for Basic', async () => {
    authenticator.authenticate.mockRejectedValue(
      new ClientAuthError('invalid_secret'),
    );

    await push(body, { authorization: 'Basic eDp5' });

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'invalid_client' }),
    );
    expect(res.set).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Basic realm="acme", error="invalid_client"',
    );
    expect(par.push).not.toHaveBeenCalled();
  });

  it('answers invalid_client without a Basic challenge to credentials in the body', async () => {
    authenticator.authenticate.mockRejectedValue(
      new ClientAuthError('invalid_secret'),
    );

    await push(body);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'invalid_client' }),
    );
    expect(res.set).not.toHaveBeenCalledWith(
      'WWW-Authenticate',
      expect.anything(),
    );
  });

  it.each([
    ['unsupported_response_type', 'Only response_type=code is supported'],
    ['invalid_request', 'PKCE (code_challenge) is required for public clients'],
  ])(
    'answers an invalid authorization request with %s',
    async (code, message) => {
      oauth.validateAuthRequest.mockRejectedValue(
        new AuthorizationRequestError(code, message),
      );

      await push(body);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: code,
        error_description: message,
      });
      expect(par.push).not.toHaveBeenCalled();
    },
  );

  it('answers a scope the client may not have with invalid_scope', async () => {
    oauth.checkTargets.mockResolvedValue({
      error: 'invalid_scope',
      description: 'Unknown scope',
    });

    await push(body);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'invalid_scope',
      error_description: 'Unknown scope',
    });
  });

  it.each([
    [{ request_uri: 'urn:ietf:params:oauth:request_uri:x' }, 'invalid_request'],
    [{ request: 'eyJ.e30.' }, 'invalid_request_object'],
    [{ prompt: 'none login' }, 'invalid_request'],
  ])('refuses %p with %s', async (extra, code) => {
    await push({ ...body, ...extra });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: code }),
    );
    expect(par.push).not.toHaveBeenCalled();
  });

  describe('with a DPoP proof (RFC 9449 §10.1)', () => {
    it('binds the request to the key of a valid proof', async () => {
      const key = await dpopKey();

      const result = await push(body, { dpop: await key.proof() });

      expect(result).toEqual(
        expect.objectContaining({ request_uri: expect.any(String) }),
      );
      expect(par.push).toHaveBeenCalledWith(
        realm,
        'app',
        expect.objectContaining({ dpop_jkt: key.jkt }),
        false,
      );
      expect(replay.claimDpopProof).toHaveBeenCalledWith(
        key.jkt,
        expect.any(String),
        expect.any(Date),
      );
      // No nonce asked for, none sent.
      expect(res.set).not.toHaveBeenCalledWith('DPoP-Nonce', expect.anything());
    });

    it('accepts dpop_jkt naming the key of the proof', async () => {
      const key = await dpopKey();

      await push({ ...body, dpop_jkt: key.jkt }, { dpop: await key.proof() });

      expect(par.push).toHaveBeenCalledWith(
        realm,
        'app',
        expect.objectContaining({ dpop_jkt: key.jkt }),
        false,
      );
    });

    it('refuses dpop_jkt naming another key than the proof', async () => {
      const key = await dpopKey();
      const other = await dpopKey();

      await push({ ...body, dpop_jkt: other.jkt }, { dpop: await key.proof() });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'invalid_dpop_proof',
        error_description: 'dpop_jkt does not match the key of the DPoP proof',
      });
      expect(par.push).not.toHaveBeenCalled();
    });

    it.each([
      [
        'another endpoint',
        { htu: PAR_URL.replace('ext/par/request', 'token') },
      ],
      ['another method', { htm: 'GET' }],
      ['an old iat', { iat: Math.floor(Date.now() / 1000) - 3600 }],
    ])('refuses a proof for %s', async (_case, claims) => {
      const key = await dpopKey();

      await push(body, { dpop: await key.proof(claims) });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'invalid_dpop_proof' }),
      );
      expect(authenticator.authenticate).not.toHaveBeenCalled();
      expect(par.push).not.toHaveBeenCalled();
    });

    it('accepts the PAR endpoint on the mTLS port', async () => {
      dpop = new DpopService(replay as never, { hmac: () => 'mac' } as never, {
        baseUrl: 'https://mtls.example.com',
      });
      controller = new PushedAuthorizationController(
        oauth as never,
        par as never,
        authenticator as never,
        { fromRequest: () => null } as never,
        dpop,
        new RequestObjectService({} as never, new ClientJwksService()),
      );
      const key = await dpopKey();
      const htu = PAR_URL.replace('id.example.com', 'mtls.example.com');

      await push(body, { dpop: await key.proof({ htu }) });

      expect(par.push).toHaveBeenCalledWith(
        realm,
        'app',
        expect.objectContaining({ dpop_jkt: key.jkt }),
        false,
      );
    });

    it('refuses a replayed proof', async () => {
      replay.claimDpopProof.mockResolvedValue(false);
      const key = await dpopKey();

      await push(body, { dpop: await key.proof() });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'invalid_dpop_proof',
        error_description: 'The DPoP proof has already been used',
      });
      expect(par.push).not.toHaveBeenCalled();
    });

    it('asks for a nonce where the realm requires one, and takes the proof that carries it', async () => {
      const nonceRealm = { ...realm, dpopNonceRequired: true } as Realm;
      const key = await dpopKey();

      await push(body, { dpop: await key.proof() }, nonceRealm);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'use_dpop_nonce' }),
      );
      const nonceCall = res.set.mock.calls.find(([h]) => h === 'DPoP-Nonce');
      expect(nonceCall).toBeDefined();
      expect(replay.claimDpopProof).not.toHaveBeenCalled();
      expect(par.push).not.toHaveBeenCalled();

      res.status.mockClear();
      await push(
        body,
        { dpop: await key.proof({ nonce: nonceCall![1] as string }) },
        nonceRealm,
      );

      expect(res.status).not.toHaveBeenCalled();
      expect(par.push).toHaveBeenCalledWith(
        nonceRealm,
        'app',
        expect.objectContaining({ dpop_jkt: key.jkt }),
        false,
      );
    });

    it('needs no proof where the realm requires nonces', async () => {
      const nonceRealm = { ...realm, dpopNonceRequired: true } as Realm;

      await push(body, {}, nonceRealm);

      expect(par.push).toHaveBeenCalledWith(
        nonceRealm,
        'app',
        expect.not.objectContaining({ dpop_jkt: expect.anything() }),
        false,
      );
    });
  });

  it('lets unexpected errors through', async () => {
    oauth.validateAuthRequest.mockRejectedValue(new Error('database down'));

    await expect(push(body)).rejects.toThrow('database down');
  });
});
