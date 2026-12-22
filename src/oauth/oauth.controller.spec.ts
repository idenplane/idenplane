import { NotFoundException, BadRequestException } from '@nestjs/common';
import { OAuthController } from './oauth.controller.js';
import type { Realm } from '@prisma/client';

describe('OAuthController', () => {
  let controller: OAuthController;
  let oauthService: { validateAuthRequest: jest.Mock };
  let themeRender: { render: jest.Mock };

  const realm = { id: 'realm-1', name: 'test-realm' } as Realm;

  beforeEach(() => {
    oauthService = { validateAuthRequest: jest.fn() };
    themeRender = { render: jest.fn() };
    controller = new OAuthController(
      oauthService as any,
      {} as any, // loginService
      {} as any, // consentService
      {} as any, // stepUpService
      themeRender as any,
      {} as never, // flowRuntime
      {} as never, // requestObjects
      {} as never, // loginFlow
      {} as never, // mfa
      {} as never, // webAuthn
    );
  });

  describe('authorize error rendering', () => {
    it('renders 400 before checking scopes when a parameter is repeated', async () => {
      const req = {};
      const res = { status: jest.fn().mockReturnThis(), redirect: jest.fn() };

      await controller.authorize(
        realm,
        { scope: ['openid', 'profile'] } as never,
        req as never,
        res as never,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(themeRender.render).toHaveBeenCalledWith(
        res,
        realm,
        'login',
        'error',
        expect.any(Object),
        req,
      );
      expect(oauthService.validateAuthRequest).not.toHaveBeenCalled();
    });

    it('renders a themed error page (not raw JSON) when the client is unknown', async () => {
      oauthService.validateAuthRequest.mockRejectedValue(
        new NotFoundException('Client not found'),
      );
      const req = {};
      const res = { status: jest.fn().mockReturnThis(), redirect: jest.fn() };

      await controller.authorize(
        realm,
        { client_id: 'ghost' },
        req as any,
        res as any,
      );

      expect(res.redirect).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(themeRender.render).toHaveBeenCalledWith(
        res,
        realm,
        'login',
        'error',
        expect.objectContaining({ errorMessage: 'Client not found' }),
        req,
      );
    });

    it('renders a themed error page on an invalid redirect_uri (status from the exception)', async () => {
      oauthService.validateAuthRequest.mockRejectedValue(
        new BadRequestException('Invalid redirect_uri'),
      );
      const req = {};
      const res = { status: jest.fn().mockReturnThis(), redirect: jest.fn() };

      await controller.authorize(
        realm,
        {
          client_id: 'test-client',
          redirect_uri: 'http://evil.example/cb',
          response_type: 'code',
        },
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(themeRender.render).toHaveBeenCalledWith(
        res,
        realm,
        'login',
        'error',
        expect.objectContaining({ errorMessage: 'Invalid redirect_uri' }),
        req,
      );
    });
  });
});

describe('OAuthController: pushed authorization requests (RFC 9126)', () => {
  const realm = { id: 'realm-1', name: 'test-realm' } as Realm;
  const pushed = {
    client_id: 'app',
    redirect_uri: 'https://app.example/cb',
    response_type: 'code',
    scope: 'openid',
    state: 'pushed-state',
  };
  let oauthService: { validateAuthRequest: jest.Mock; checkTargets: jest.Mock };
  let themeRender: { render: jest.Mock };
  let par: { consume: jest.Mock; hasGrant: jest.Mock };
  let requestObjects: { fromAuthorizationEndpoint: jest.Mock };
  let controller: OAuthController;
  let res: { status: jest.Mock; redirect: jest.Mock };

  beforeEach(() => {
    oauthService = {
      validateAuthRequest: jest.fn().mockResolvedValue({ clientId: 'app' }),
      // Stops the request right after the PAR checks, at a redirect.
      checkTargets: jest
        .fn()
        .mockResolvedValue({ error: 'invalid_scope', description: 'stop' }),
    };
    themeRender = { render: jest.fn() };
    par = {
      consume: jest.fn().mockResolvedValue(pushed),
      hasGrant: jest.fn().mockResolvedValue(false),
    };
    requestObjects = {
      fromAuthorizationEndpoint: jest.fn().mockResolvedValue(pushed),
    };
    res = { status: jest.fn().mockReturnThis(), redirect: jest.fn() };
    controller = new OAuthController(
      oauthService as any,
      {} as any, // loginService
      {} as any, // consentService
      {} as any, // stepUpService
      themeRender as any,
      {} as any, // flowRuntime
      requestObjects as never,
      {} as never, // loginFlow
      {} as never, // mfa
      {} as never, // webAuthn
      undefined, // i18n
      par as any,
    );
  });

  const redirectedTo = () => new URL(res.redirect.mock.calls[0][1] as string);

  it('uses only the verified request object parameters', async () => {
    await controller.authorize(
      realm,
      {
        client_id: 'app',
        request: 'signed-jwt',
        state: 'outside',
        scope: 'other',
      },
      {} as any,
      res as any,
    );
    expect(requestObjects.fromAuthorizationEndpoint).toHaveBeenCalledWith(
      realm,
      'app',
      'signed-jwt',
    );
    expect(oauthService.validateAuthRequest).toHaveBeenCalledWith(
      realm,
      pushed,
    );
    expect(redirectedTo().searchParams.get('state')).toBe('pushed-state');
  });

  it('refuses request and request_uri together before consuming the URI', async () => {
    await controller.authorize(
      realm,
      {
        client_id: 'app',
        request: 'signed-jwt',
        request_uri: 'urn:ietf:params:oauth:request_uri:x',
      },
      {} as any,
      res as any,
    );
    expect(par.consume).not.toHaveBeenCalled();
    expect(requestObjects.fromAuthorizationEndpoint).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('serves the pushed parameters, ignoring everything sent next to request_uri', async () => {
    await controller.authorize(
      realm,
      {
        client_id: 'app',
        request_uri: 'urn:ietf:params:oauth:request_uri:abc',
        redirect_uri: 'https://evil.example/cb',
        scope: 'openid admin',
        state: 'browser-state',
      },
      {} as any,
      res as any,
    );

    expect(par.consume).toHaveBeenCalledWith(
      realm,
      'app',
      'urn:ietf:params:oauth:request_uri:abc',
    );
    expect(oauthService.validateAuthRequest).toHaveBeenCalledWith(
      realm,
      pushed,
    );
    expect(redirectedTo().origin).toBe('https://app.example');
    expect(redirectedTo().searchParams.get('state')).toBe('pushed-state');
  });

  it('renders an error page for an unknown, used or expired request_uri', async () => {
    par.consume.mockResolvedValue(null);

    await controller.authorize(
      realm,
      { client_id: 'app', request_uri: 'urn:ietf:params:oauth:request_uri:x' },
      {} as any,
      res as any,
    );

    expect(oauthService.validateAuthRequest).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(themeRender.render).toHaveBeenCalledWith(
      res,
      realm,
      'login',
      'error',
      expect.objectContaining({
        errorMessage:
          'This sign-in request has expired or was already used. Please start again from the application.',
      }),
      {},
    );
  });

  it('refuses a request_uri without client_id', async () => {
    await controller.authorize(
      realm,
      { request_uri: 'urn:ietf:params:oauth:request_uri:x' },
      {} as any,
      res as any,
    );

    expect(par.consume).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('refuses a plain request where PAR is required', async () => {
    oauthService.validateAuthRequest.mockResolvedValue({
      clientId: 'app',
      requirePushedAuthorizationRequests: true,
    });

    await controller.authorize(realm, pushed, {} as any, res as any);

    expect(redirectedTo().searchParams.get('error')).toBe('invalid_request');
    expect(redirectedTo().searchParams.get('state')).toBe('pushed-state');
    expect(oauthService.checkTargets).not.toHaveBeenCalled();
  });

  it('refuses a plain request where the realm requires PAR', async () => {
    await controller.authorize(
      { ...realm, requirePushedAuthorizationRequests: true } as Realm,
      pushed,
      {} as any,
      res as any,
    );

    expect(redirectedTo().searchParams.get('error')).toBe('invalid_request');
  });

  it('serves a required-PAR sign-in coming back with the pushed parameters', async () => {
    oauthService.validateAuthRequest.mockResolvedValue({
      clientId: 'app',
      requirePushedAuthorizationRequests: true,
    });
    par.hasGrant.mockResolvedValue(true);

    await controller.authorize(realm, pushed, {} as any, res as any);

    expect(par.hasGrant).toHaveBeenCalledWith(realm, pushed, {
      pushed: true,
      signed: false,
    });
    expect(oauthService.checkTargets).toHaveBeenCalled();
  });

  it('serves a pushed request where PAR is required', async () => {
    oauthService.validateAuthRequest.mockResolvedValue({
      clientId: 'app',
      requirePushedAuthorizationRequests: true,
    });

    await controller.authorize(
      realm,
      { client_id: 'app', request_uri: 'urn:ietf:params:oauth:request_uri:a' },
      {} as any,
      res as any,
    );

    expect(par.hasGrant).not.toHaveBeenCalled();
    expect(oauthService.checkTargets).toHaveBeenCalled();
  });
});
