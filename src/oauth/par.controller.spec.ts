import type { Realm } from '@prisma/client';
import { PushedAuthorizationController } from './par.controller.js';
import { AuthorizationRequestError } from './oauth.service.js';
import { ClientAuthError } from '../client-auth/client-authenticator.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';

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

  const body = {
    client_id: 'app',
    client_secret: 'secret',
    response_type: 'code',
    redirect_uri: 'https://app.example/cb',
    scope: 'openid',
    state: 's1',
  };
  const push = (b: Record<string, unknown>, headers = {}) =>
    controller.push(realm, b, { headers } as never, res as never);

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
    controller = new PushedAuthorizationController(
      oauth as never,
      par as never,
      authenticator as never,
      { fromRequest: () => null } as never,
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
    expect(par.push).toHaveBeenCalledWith(realm, 'app', stored);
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
    [{ request: 'eyJ.e30.' }, 'request_not_supported'],
    [{ prompt: 'none login' }, 'invalid_request'],
  ])('refuses %p with %s', async (extra, code) => {
    await push({ ...body, ...extra });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: code }),
    );
    expect(par.push).not.toHaveBeenCalled();
  });

  it('lets unexpected errors through', async () => {
    oauth.validateAuthRequest.mockRejectedValue(new Error('database down'));

    await expect(push(body)).rejects.toThrow('database down');
  });
});
