import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
jest.mock('../crypto/jwk.service.js', () => ({ JwkService: jest.fn() }));

import {
  UnauthorizedException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { TokensController } from './tokens.controller.js';
import { ClientAuthenticator } from '../client-auth/client-authenticator.js';
import { ClientCertificateResolverRegistry } from '../client-auth/client-certificate-resolver.js';
import { ClientCertificateSource } from '../mtls/client-certificate.source.js';
import { loadMtlsConfig } from '../mtls/mtls-config.js';
import type { Realm } from '@prisma/client';
import type { ThemeRenderService } from '../theme/theme-render.service.js';

describe('TokensController', () => {
  let controller: TokensController;
  let render: jest.Mock;
  let mockTokensService: {
    introspect: jest.Mock;
    revoke: jest.Mock;
    logout: jest.Mock;
    logoutByIdToken: jest.Mock;
    validatePostLogoutRedirectUri: jest.Mock;
    invalidateLoginSession: jest.Mock;
    userinfo: jest.Mock;
    assertTokenBelongsToClient: jest.Mock;
  };
  let mockPrisma: {
    client: { findUnique: jest.Mock };
  };
  let mockClientSecrets: {
    verify: jest.Mock;
  };

  const realm = {
    id: 'realm-1',
    name: 'test-realm',
    enabled: true,
  } as Realm;

  const publicClient = {
    id: 'c1',
    clientId: 'public-app',
    clientType: 'PUBLIC',
    clientSecret: null,
    enabled: true,
  };

  const confidentialClient = {
    id: 'c2',
    clientId: 'confidential-app',
    clientType: 'CONFIDENTIAL',
    clientSecret: 'hashed-secret',
    enabled: true,
  };

  beforeEach(() => {
    render = jest.fn();
    mockTokensService = {
      introspect: jest.fn(),
      revoke: jest.fn(),
      logout: jest.fn(),
      logoutByIdToken: jest.fn().mockResolvedValue(undefined),
      validatePostLogoutRedirectUri: jest.fn().mockResolvedValue(undefined),
      invalidateLoginSession: jest.fn().mockResolvedValue(undefined),
      userinfo: jest.fn(),
      assertTokenBelongsToClient: jest.fn().mockResolvedValue(undefined),
    };

    mockPrisma = {
      client: {
        findUnique: jest.fn().mockResolvedValue(publicClient),
      },
    };

    mockClientSecrets = {
      verify: jest.fn().mockResolvedValue(true),
    };

    controller = new TokensController(
      mockTokensService as any,
      new ClientAuthenticator(
        lookupsBackedBy(mockPrisma as any) as any,
        mockClientSecrets as any,
        new ClientCertificateResolverRegistry(),
        { enabled: false },
        { retryAfter: async () => null, recordFailure: async () => {} } as any,
      ),
      new ClientCertificateSource(loadMtlsConfig({})),
      { render } as unknown as ThemeRenderService,
    );
  });

  const mockReq = (overrides: Record<string, unknown> = {}) =>
    ({
      ip: '127.0.0.1',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      connection: { remoteAddress: '127.0.0.1' },
      ...overrides,
    }) as any;

  describe('introspect', () => {
    it.each(['introspect', 'revoke'] as const)(
      'answers invalid_request when %s omits token',
      async (method) => {
        await expect(
          controller[method](
            realm,
            { token: '', client_id: 'public-app' },
            mockReq(),
          ),
        ).rejects.toMatchObject({
          response: {
            error: 'invalid_request',
            error_description: 'token is required',
          },
          status: 400,
        });
      },
    );

    it('should authenticate client and call tokensService.introspect', async () => {
      const body = { token: 'some-token', client_id: 'public-app' };
      mockTokensService.introspect.mockResolvedValue({
        active: true,
        sub: 'user-1',
      });

      const result = await controller.introspect(realm, body, mockReq());

      expect(mockPrisma.client.findUnique).toHaveBeenCalled();
      expect(mockTokensService.introspect).toHaveBeenCalledWith(
        realm,
        'some-token',
      );
      expect(result).toEqual({ active: true, sub: 'user-1' });
    });

    it('should reject requests without client_id', async () => {
      await expect(
        controller.introspect(realm, { token: 'tok' }, mockReq()),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should authenticate confidential client with secret', async () => {
      mockPrisma.client.findUnique.mockResolvedValue(confidentialClient);
      mockTokensService.introspect.mockResolvedValue({
        active: true,
        azp: 'confidential-app',
      });
      const body = {
        token: 'tok',
        client_id: 'confidential-app',
        client_secret: 'raw-secret',
      };

      await controller.introspect(realm, body, mockReq());

      expect(mockClientSecrets.verify).toHaveBeenCalledWith(
        confidentialClient,
        'raw-secret',
      );
      expect(mockTokensService.introspect).toHaveBeenCalled();
    });

    it('should support HTTP Basic authentication', async () => {
      mockTokensService.introspect.mockResolvedValue({
        active: true,
        azp: 'public-app',
      });
      const basicAuth = Buffer.from('public-app:').toString('base64');
      const req = mockReq({ headers: { authorization: `Basic ${basicAuth}` } });

      await controller.introspect(realm, { token: 'tok' }, req);

      expect(mockTokensService.introspect).toHaveBeenCalled();
    });

    it('keeps its own error wording for a wrong secret', async () => {
      mockPrisma.client.findUnique.mockResolvedValue(confidentialClient);
      mockClientSecrets.verify.mockResolvedValue(false);

      await expect(
        controller.introspect(
          realm,
          { token: 'tok', client_id: 'confidential-app', client_secret: 'bad' },
          mockReq(),
        ),
      ).rejects.toMatchObject({
        response: {
          error: 'invalid_client',
          error_description: 'Invalid client credentials.',
        },
      });
    });

    it('requires the secret of a confidential client', async () => {
      mockPrisma.client.findUnique.mockResolvedValue(confidentialClient);

      await expect(
        controller.introspect(
          realm,
          { token: 'tok', client_id: 'confidential-app' },
          mockReq(),
        ),
      ).rejects.toMatchObject({
        response: {
          error: 'invalid_client',
          error_description:
            'client_secret is required for confidential clients.',
        },
      });
    });

    it('rejects HTTP Basic together with client_secret as invalid_request', async () => {
      mockPrisma.client.findUnique.mockResolvedValue(confidentialClient);
      const basicAuth = Buffer.from('confidential-app:raw-secret').toString(
        'base64',
      );

      await expect(
        controller.introspect(
          realm,
          { token: 'tok', client_secret: 'raw-secret' },
          mockReq({ headers: { authorization: `Basic ${basicAuth}` } }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { error: 'invalid_request' },
      });
      expect(mockTokensService.introspect).not.toHaveBeenCalled();
    });

    it('authenticates a confidential client with HTTP Basic', async () => {
      mockPrisma.client.findUnique.mockResolvedValue(confidentialClient);
      mockTokensService.introspect.mockResolvedValue({
        active: true,
        azp: 'confidential-app',
      });
      const basicAuth = Buffer.from('confidential-app:raw-secret').toString(
        'base64',
      );

      const result = await controller.introspect(
        realm,
        { token: 'tok' },
        mockReq({ headers: { authorization: `Basic ${basicAuth}` } }),
      );

      expect(mockClientSecrets.verify).toHaveBeenCalledWith(
        confidentialClient,
        'raw-secret',
      );
      expect(result).toEqual({ active: true, azp: 'confidential-app' });
    });
  });

  describe('revoke', () => {
    it('should authenticate client and call tokensService.revoke', async () => {
      const body = {
        token: 'some-token',
        token_type_hint: 'refresh_token' as const,
        client_id: 'public-app',
      };

      await controller.revoke(realm, body, mockReq());

      expect(mockTokensService.revoke).toHaveBeenCalledWith(
        realm,
        'some-token',
        'refresh_token',
      );
    });

    it('should reject revoke without client authentication', async () => {
      await expect(
        controller.revoke(realm, { token: 'some-token' }, mockReq()),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects HTTP Basic together with client_secret as invalid_request', async () => {
      const basicAuth = Buffer.from('confidential-app:raw-secret').toString(
        'base64',
      );

      await expect(
        controller.revoke(
          realm,
          { token: 'some-token', client_secret: 'raw-secret' },
          mockReq({ headers: { authorization: `Basic ${basicAuth}` } }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { error: 'invalid_request' },
      });
      expect(mockTokensService.revoke).not.toHaveBeenCalled();
    });

    it('rejects a disabled client', async () => {
      mockPrisma.client.findUnique.mockResolvedValue({
        ...publicClient,
        enabled: false,
      });

      await expect(
        controller.revoke(
          realm,
          { token: 'some-token', client_id: 'public-app' },
          mockReq(),
        ),
      ).rejects.toMatchObject({
        response: {
          error: 'invalid_client',
          error_description: 'Invalid client_id or client is disabled.',
        },
      });
    });
  });

  describe('logout', () => {
    it('passes client_id along with the refresh token for logout events', async () => {
      const body = { refresh_token: 'rt-123', client_id: 'my-app' };
      const req = mockReq();

      const res = { status: jest.fn().mockReturnThis(), send: jest.fn() };
      await controller.logout(realm, body, req, res as never);

      expect(mockTokensService.logout).toHaveBeenCalledWith(
        realm,
        '127.0.0.1',
        'rt-123',
        'my-app',
      );
    });
  });

  describe('logoutGet (RP-initiated logout)', () => {
    const mockRes = () =>
      ({
        redirect: jest.fn(),
        status: jest.fn().mockReturnThis(),
        send: jest.fn(),
        clearCookie: jest.fn(),
        setHeader: jest.fn(),
        vary: jest.fn(),
      }) as any;

    it('keeps a state-only POST a no-op even with an SSO cookie', async () => {
      const req = mockReq({ cookies: { IDENPLANE_SESSION: 'sso-token-abc' } });
      const res = mockRes();

      await controller.logout(realm, { state: 'state' }, req, res);

      expect(res.status).toHaveBeenCalledWith(204);
      expect(res.clearCookie).not.toHaveBeenCalled();
      expect(mockTokensService.invalidateLoginSession).not.toHaveBeenCalled();
      expect(mockTokensService.logoutByIdToken).not.toHaveBeenCalled();
    });

    it.each([
      'state',
      'refresh_token',
      'id_token_hint',
      'client_id',
      'post_logout_redirect_uri',
    ])('refuses a repeated %s before starting logout', async (field) => {
      const res = mockRes();

      await expect(
        controller.logout(
          realm,
          { [field]: ['one', 'two'] } as never,
          mockReq(),
          res,
        ),
      ).rejects.toMatchObject({ response: { error: 'invalid_request' } });

      expect(mockTokensService.logout).not.toHaveBeenCalled();
      expect(mockTokensService.logoutByIdToken).not.toHaveBeenCalled();
    });

    it('uses the RP logout parameters from a POST body', async () => {
      const req = mockReq({ cookies: { IDENPLANE_SESSION: 'sso-token-abc' } });
      const res = mockRes();
      await controller.logout(
        realm,
        {
          id_token_hint: 'id-token',
          client_id: 'public-app',
          post_logout_redirect_uri: 'https://app.example/signed-out',
          state: 'kept',
        },
        req,
        res,
      );
      expect(
        mockTokensService.validatePostLogoutRedirectUri,
      ).toHaveBeenCalledWith(
        realm,
        'https://app.example/signed-out',
        'id-token',
        'public-app',
      );
      expect(mockTokensService.logoutByIdToken).toHaveBeenCalledWith(
        realm,
        '127.0.0.1',
        'id-token',
        { clientId: 'public-app' },
      );
      expect(mockTokensService.invalidateLoginSession).toHaveBeenCalledWith(
        'sso-token-abc',
      );
      expect(res.clearCookie).toHaveBeenCalledWith(
        'IDENPLANE_SESSION',
        expect.any(Object),
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'https://app.example/signed-out?state=kept',
      );
      expect(mockTokensService.logout).not.toHaveBeenCalled();
    });

    it('invalidates the SSO session and clears IDENPLANE_SESSION with the matching path', async () => {
      const req = mockReq({ cookies: { IDENPLANE_SESSION: 'sso-token-abc' } });
      const res = mockRes();

      await controller.logoutGet(
        realm,
        'id-token-hint',
        undefined,
        undefined,
        req,
        res,
      );

      expect(mockTokensService.invalidateLoginSession).toHaveBeenCalledWith(
        'sso-token-abc',
      );
      // The cookie was set with path `/realms/<name>`; clearing with any other
      // path silently no-ops in the browser, so assert the path explicitly.
      expect(res.clearCookie).toHaveBeenCalledWith(
        'IDENPLANE_SESSION',
        expect.objectContaining({ path: `/realms/${realm.name}` }),
      );
      expect(res.status).toHaveBeenCalledWith(204);
    });

    it.each([{ 'sec-fetch-mode': 'navigate' }])(
      'renders the signed-out page for navigation headers %j',
      async (headers) => {
        const req = mockReq({
          headers,
          accepts: jest.fn().mockReturnValue('html'),
        });
        const res = mockRes();

        await controller.logoutGet(
          realm,
          undefined,
          undefined,
          undefined,
          req,
          res,
        );

        expect(res.setHeader).toHaveBeenCalledWith(
          'Content-Type',
          'text/html; charset=utf-8',
        );
        expect(res.vary).toHaveBeenCalledWith(
          'Accept, Sec-Fetch-Mode',
        );
        expect(render).toHaveBeenCalledWith(
          res,
          realm,
          'login',
          'signed-out',
          { pageTitle: 'You are signed out' },
          req,
          { hideLanguageSwitcher: true },
        );
      },
    );

    it('returns 204 to an API request that accepts HTML', async () => {
      const req = mockReq({ headers: { accept: 'text/html' } });
      const res = mockRes();

      await controller.logoutGet(
        realm,
        undefined,
        undefined,
        undefined,
        req,
        res,
      );

      expect(res.status).toHaveBeenCalledWith(204);
      expect(res.send).toHaveBeenCalledWith();
      expect(render).not.toHaveBeenCalled();
    });

    it('passes client_id through and clears the cookie when redirecting', async () => {
      const req = mockReq({ cookies: { IDENPLANE_SESSION: 'sso-token-abc' } });
      const res = mockRes();

      await controller.logoutGet(
        realm,
        undefined,
        'https://app.example.com/after-logout',
        'xyz',
        req,
        res,
        'my-app',
      );

      expect(
        mockTokensService.validatePostLogoutRedirectUri,
      ).toHaveBeenCalledWith(
        realm,
        'https://app.example.com/after-logout',
        undefined,
        'my-app',
      );
      expect(res.clearCookie).toHaveBeenCalledWith(
        'IDENPLANE_SESSION',
        expect.objectContaining({ path: `/realms/${realm.name}` }),
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'https://app.example.com/after-logout?state=xyz',
      );
    });

    it('passes the refused URI for auditing and redirects with a login message key', async () => {
      mockTokensService.validatePostLogoutRedirectUri.mockRejectedValue(
        new BadRequestException(
          'post_logout_redirect_uri is not valid for this client',
        ),
      );
      const req = mockReq({ cookies: { IDENPLANE_SESSION: 'sso-token-abc' } });
      const res = mockRes();

      await controller.logoutGet(
        realm,
        'id-token-hint',
        'https://evil.example.com/steal',
        undefined,
        req,
        res,
      );

      expect(mockTokensService.logoutByIdToken).toHaveBeenCalledWith(
        realm,
        '127.0.0.1',
        'id-token-hint',
        {
          clientId: undefined,
          rejectedRedirectUri: 'https://evil.example.com/steal',
        },
      );
      // Clear the session cookie even when the redirect URI is invalid.
      expect(mockTokensService.invalidateLoginSession).toHaveBeenCalledWith(
        'sso-token-abc',
      );
      expect(res.clearCookie).toHaveBeenCalledWith(
        'IDENPLANE_SESSION',
        expect.objectContaining({ path: `/realms/${realm.name}` }),
      );
      expect(res.redirect).toHaveBeenCalledWith(
        `/realms/${realm.name}/login?error=msgLogoutReturnFailed`,
      );
    });

    it('skips SSO invalidation when no session cookie is present', async () => {
      const req = mockReq();
      const res = mockRes();

      await controller.logoutGet(
        realm,
        'id-token-hint',
        undefined,
        undefined,
        req,
        res,
      );

      expect(mockTokensService.invalidateLoginSession).not.toHaveBeenCalled();
    });
  });

  describe('userinfo', () => {
    it('should extract Bearer token and call tokensService.userinfo', async () => {
      const req = mockReq({ headers: { authorization: 'Bearer abc-123' } });
      const expected = { sub: 'user-1', email: 'user@test.com' };
      mockTokensService.userinfo.mockResolvedValue(expected);

      const result = await controller.userinfo(realm, req);

      expect(mockTokensService.userinfo).toHaveBeenCalledWith(
        realm,
        'abc-123',
        expect.any(Function),
        expect.objectContaining({ scheme: 'Bearer' }),
      );
      expect(result).toEqual(expected);
    });

    it('takes a token sent with the DPoP scheme, with the request proof (RFC 9449 §7.1)', async () => {
      const req = mockReq({
        method: 'GET',
        headers: { authorization: 'DPoP abc-123', dpop: 'eyJ.proof.sig' },
      });
      mockTokensService.userinfo.mockResolvedValue({ sub: 'user-1' });

      await controller.userinfo(realm, req);

      expect(mockTokensService.userinfo).toHaveBeenCalledWith(
        realm,
        'abc-123',
        expect.any(Function),
        { scheme: 'DPoP', proof: 'eyJ.proof.sig', method: 'GET' },
      );
    });

    it('challenges a missing token with bare Bearer', () => {
      const req = mockReq();

      expect(() => controller.userinfo(realm, req)).toThrow(
        expect.objectContaining({ wwwAuthenticate: 'Bearer', status: 401 }),
      );
      expect(mockTokensService.userinfo).not.toHaveBeenCalled();
    });

    it('challenges an unsupported scheme with bare Bearer', () => {
      const req = mockReq({ headers: { authorization: 'Basic dXNlcjpwYXNz' } });

      expect(() => controller.userinfo(realm, req)).toThrow(
        expect.objectContaining({ wwwAuthenticate: 'Bearer', status: 401 }),
      );
      expect(mockTokensService.userinfo).not.toHaveBeenCalled();
    });
  });

  describe('introspection by a resource server (RFC 7662 §4)', () => {
    const API = 'https://api.example.com';
    const apiClient = {
      id: 'c3',
      clientId: 'orders-api',
      clientType: 'CONFIDENTIAL',
      clientSecret: 'hashed-secret',
      enabled: true,
      resourceIdentifier: API,
    };
    const introspectAs = (client: Record<string, unknown>, secret = true) => {
      mockPrisma.client.findUnique.mockResolvedValue(client);
      return controller.introspect(
        realm,
        {
          token: 'tok',
          client_id: client['clientId'] as string,
          ...(secret ? { client_secret: 'raw-secret' } : {}),
        },
        mockReq(),
      );
    };

    it("answers the API named by the token's resource identifier", async () => {
      const token = { active: true, azp: 'web-app', aud: API, sub: 'user-1' };
      mockTokensService.introspect.mockResolvedValue(token);

      await expect(introspectAs(apiClient)).resolves.toEqual(token);
    });

    it('answers a client named in aud by its client_id (an audience mapper)', async () => {
      const token = {
        active: true,
        azp: 'web-app',
        aud: ['web-app', 'orders-api'],
      };
      mockTokensService.introspect.mockResolvedValue(token);

      await expect(
        introspectAs({ ...apiClient, resourceIdentifier: null }),
      ).resolves.toEqual(token);
    });

    it('still answers the client the token was issued to', async () => {
      const token = { active: true, azp: 'confidential-app', aud: API };
      mockTokensService.introspect.mockResolvedValue(token);

      await expect(introspectAs(confidentialClient)).resolves.toEqual(token);
    });

    it('tells any other client the token is inactive', async () => {
      mockTokensService.introspect.mockResolvedValue({
        active: true,
        azp: 'web-app',
        aud: API,
      });

      const debug = jest
        .spyOn(Logger.prototype, 'debug')
        .mockImplementation(() => undefined);
      try {
        await expect(
          introspectAs({
            ...apiClient,
            clientId: 'third-party',
            resourceIdentifier: 'https://other.example.com',
          }),
        ).resolves.toEqual({ active: false });
        expect(debug).toHaveBeenCalledWith(
          expect.stringContaining('third-party'),
        );
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('audience'));
      } finally {
        debug.mockRestore();
      }
    });

    it('does not let a public client in aud introspect without a credential', async () => {
      mockTokensService.introspect.mockResolvedValue({
        active: true,
        azp: 'web-app',
        aud: ['web-app', 'public-app'],
      });

      await expect(introspectAs(publicClient, false)).resolves.toEqual({
        active: false,
      });
    });

    describe('tokens of NHI identities and service accounts (no client of their own)', () => {
      const nhiToken = (aud: unknown) => ({
        active: true,
        sub: 'nhi:nhi-1',
        azp: 'nhi:nhi-1',
        client_id: 'nhi:nhi-1',
        aud,
      });
      const apiKeyToken = (aud: unknown) => ({
        active: true,
        sub: 'service-account:sa-1',
        azp: 'service-account:sa-1',
        client_id: 'service-account:sa-1',
        aud,
      });

      it.each([
        ['an NHI token', nhiToken(API)],
        ['a service-account API key token', apiKeyToken(API)],
        ['an NHI token for several APIs', nhiToken([API, 'https://b.example'])],
      ])('answers the resource server %s names in aud', async (_n, token) => {
        mockTokensService.introspect.mockResolvedValue(token);
        await expect(introspectAs(apiClient)).resolves.toEqual(token);
      });

      it.each([
        ['an NHI token', nhiToken(API)],
        ['a service-account API key token', apiKeyToken(API)],
      ])(
        'tells a client %s does not name that it is inactive',
        async (_n, token) => {
          mockTokensService.introspect.mockResolvedValue(token);
          await expect(
            introspectAs({
              ...apiClient,
              clientId: 'third-party',
              resourceIdentifier: 'https://other.example.com',
            }),
          ).resolves.toEqual({ active: false });
        },
      );

      it('does not let a public client named in aud introspect without a credential', async () => {
        mockTokensService.introspect.mockResolvedValue(
          nhiToken(['public-app']),
        );
        await expect(introspectAs(publicClient, false)).resolves.toEqual({
          active: false,
        });
      });

      it.each([
        ['nhi:nhi-1', nhiToken('nhi:nhi-1'), true],
        ['nhi:nhi-1', nhiToken('nhi:nhi-1'), false],
        ['service-account:sa-1', apiKeyToken('service-account:sa-1'), true],
        ['service-account:sa-1', apiKeyToken('service-account:sa-1'), false],
      ])(
        'never takes a client whose client_id is spelled %s for the token’s own',
        async (clientId, token, confidential) => {
          mockTokensService.introspect.mockResolvedValue(token);
          const caller = confidential
            ? { ...apiClient, clientId, resourceIdentifier: null }
            : { ...publicClient, clientId };
          await expect(introspectAs(caller, confidential)).resolves.toEqual({
            active: false,
          });
        },
      );
    });
  });
});
