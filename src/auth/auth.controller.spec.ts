jest.mock('../crypto/jwk.service.js', () => ({ JwkService: jest.fn() }));

import { HttpException, HttpStatus } from '@nestjs/common';
import {
  AuthController,
  PASSWORD_GRANT_DEPRECATION,
  PASSWORD_GRANT_DEPRECATION_LINK,
} from './auth.controller.js';
import { OAuthTokenError } from './oauth-token-error.js';
import { ClientCertificateSource } from '../mtls/client-certificate.source.js';
import { loadMtlsConfig } from '../mtls/mtls-config.js';
import type { Realm } from '@prisma/client';
import { DpopProofError } from '../dpop/dpop-proof.js';

describe('AuthController', () => {
  let controller: AuthController;
  let mockAuthService: { handleTokenRequest: jest.Mock };
  let dpop: { verify: jest.Mock; issueNonce: jest.Mock };

  const realm = {
    id: 'realm-1',
    name: 'test-realm',
    enabled: true,
  } as Realm;

  const req = {
    ip: '127.0.0.1',
    headers: { 'user-agent': 'test-agent' },
    socket: { remoteAddress: '127.0.0.1' },
    connection: { remoteAddress: '127.0.0.1' },
  };

  let res: {
    set: jest.Mock;
    status: jest.Mock;
    json: jest.Mock;
  };

  beforeEach(() => {
    mockAuthService = {
      handleTokenRequest: jest.fn(),
    };
    dpop = {
      verify: jest.fn(),
      issueNonce: jest.fn().mockReturnValue('nonce-1'),
    };

    res = {
      set: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    controller = new AuthController(
      mockAuthService as any,
      new ClientCertificateSource(loadMtlsConfig({})),
      dpop as any,
    );
  });

  describe('token', () => {
    describe('DPoP (RFC 9449)', () => {
      const proofReq = (proof = 'eyJ.proof.sig') => ({
        ...req,
        method: 'POST',
        headers: { ...req.headers, dpop: proof },
      });

      it('checks the proof for the token endpoint and passes it to the service', async () => {
        const verified = { jkt: 'jkt-1', jti: 'j', iat: 1 };
        dpop.verify.mockResolvedValue(verified);
        await controller.token(realm, {}, proofReq() as any, res as any);
        expect(dpop.verify).toHaveBeenCalledWith(
          realm,
          { proof: 'eyJ.proof.sig', method: 'POST' },
          {
            path: '/realms/test-realm/protocol/openid-connect/token',
            requireNonce: false,
          },
        );
        const ctx = mockAuthService.handleTokenRequest.mock.calls[0][4];
        expect(ctx.dpop).toBe(verified);
      });

      it('answers 400 invalid_dpop_proof for a refused proof', async () => {
        dpop.verify.mockRejectedValue(new DpopProofError('htu'));
        await controller.token(realm, {}, proofReq() as any, res as any);
        expect(mockAuthService.handleTokenRequest).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
          error: 'invalid_dpop_proof',
          error_description: new DpopProofError('htu').message,
        });
      });

      it('asks for a nonce with use_dpop_nonce and a DPoP-Nonce header where the realm requires one', async () => {
        const nonceRealm = { ...realm, dpopNonceRequired: true } as Realm;
        dpop.verify.mockRejectedValue(new DpopProofError('nonce'));
        await controller.token(nonceRealm, {}, proofReq() as any, res as any);
        expect(dpop.verify.mock.calls[0][2]).toMatchObject({
          requireNonce: true,
        });
        expect(res.set).toHaveBeenCalledWith('DPoP-Nonce', 'nonce-1');
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ error: 'use_dpop_nonce' }),
        );
      });

      it('sends no nonce where the realm does not require them', async () => {
        mockAuthService.handleTokenRequest.mockResolvedValue({});
        await controller.token(realm, {}, req as any, res as any);
        expect(dpop.issueNonce).not.toHaveBeenCalled();
        expect(dpop.verify).not.toHaveBeenCalled();
      });
    });

    it('should call authService.handleTokenRequest with correct arguments', () => {
      const body = {
        grant_type: 'password',
        username: 'user',
        password: 'pass',
      };

      controller.token(realm, body, req as any, res as any);

      expect(mockAuthService.handleTokenRequest).toHaveBeenCalledWith(
        realm,
        body,
        '127.0.0.1',
        'test-agent',
        { authorization: undefined, clientCert: null },
      );
    });

    it('passes the Authorization header to the service instead of merging it into the body', () => {
      const authorization = `Basic ${Buffer.from('app:secret').toString('base64')}`;
      const body = { grant_type: 'client_credentials' };

      controller.token(
        realm,
        body,
        { ...req, headers: { ...req.headers, authorization } } as any,
        res as any,
      );

      const [, passedBody, , , ctx] =
        mockAuthService.handleTokenRequest.mock.calls[0];
      expect(passedBody).toBe(body);
      expect(ctx).toEqual({ authorization, clientCert: null });
    });

    it('answers 400 invalid_request for a malformed certificate header from a trusted proxy', async () => {
      controller = new AuthController(
        mockAuthService as any,
        new ClientCertificateSource(
          loadMtlsConfig({
            MTLS_ENABLED: 'true',
            MTLS_PROXY_CERT_HEADER: 'x-client-cert',
            MTLS_TRUSTED_PROXY_CIDRS: '127.0.0.1',
          }),
        ),
        dpop as any,
      );

      await controller.token(
        realm,
        { grant_type: 'client_credentials' },
        {
          ...req,
          headers: { ...req.headers, 'x-client-cert': 'garbage' },
        } as any,
        res as any,
      );

      expect(mockAuthService.handleTokenRequest).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'invalid_request' }),
      );
    });

    it('should return the result from authService.handleTokenRequest', async () => {
      const expected = { access_token: 'tok', token_type: 'Bearer' };
      mockAuthService.handleTokenRequest.mockResolvedValue(expected);

      const result = await controller.token(realm, {}, req as any, res as any);

      expect(result).toEqual(expected);
    });

    it('should pass the exact body object without modification', () => {
      const body = {
        grant_type: 'client_credentials',
        client_id: 'my-client',
        client_secret: 's3cret',
      };

      controller.token(realm, body, req as any, res as any);

      expect(mockAuthService.handleTokenRequest).toHaveBeenCalledTimes(1);
      const [passedRealm, passedBody] =
        mockAuthService.handleTokenRequest.mock.calls[0];
      expect(passedRealm).toBe(realm);
      expect(passedBody).toBe(body);
    });
  });

  describe('token - RFC 6749 §5.2 error serialization', () => {
    it('serializes unsupported_grant_type as 400 { error } with no description', async () => {
      mockAuthService.handleTokenRequest.mockRejectedValue(
        new OAuthTokenError('unsupported_grant_type', undefined, 400),
      );

      await controller.token(
        realm,
        { grant_type: 'banana' },
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'unsupported_grant_type',
      });
    });

    it('serializes invalid_grant as 400 { error, error_description }', async () => {
      mockAuthService.handleTokenRequest.mockRejectedValue(
        new OAuthTokenError(
          'invalid_grant',
          'Invalid or expired refresh token',
          400,
        ),
      );

      await controller.token(
        realm,
        { grant_type: 'refresh_token', refresh_token: 'bad' },
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'invalid_grant',
        error_description: 'Invalid or expired refresh token',
      });
    });

    it('serializes invalid_client as 401 with a WWW-Authenticate header', async () => {
      mockAuthService.handleTokenRequest.mockRejectedValue(
        new OAuthTokenError(
          'invalid_client',
          'Invalid client credentials',
          401,
        ),
      );

      await controller.token(
        realm,
        {
          grant_type: 'client_credentials',
          client_id: 'x',
          client_secret: 'y',
        },
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'invalid_client',
        error_description: 'Invalid client credentials',
      });
      expect(res.set).toHaveBeenCalledWith(
        'WWW-Authenticate',
        'Basic realm="test-realm", error="invalid_client"',
      );
    });

    it('sends a throttled grant as 429 with Retry-After and its rate-limit headers', async () => {
      const err = new OAuthTokenError(
        'invalid_grant',
        'Rate limit exceeded (5/5 per minute)',
        429,
      );
      err.retryAfterSeconds = 60;
      err.headers = { 'X-RateLimit-Limit': '5', 'X-RateLimit-Remaining': '0' };
      mockAuthService.handleTokenRequest.mockRejectedValue(err);

      await controller.token(
        realm,
        {
          grant_type: 'urn:idenplane:params:oauth:grant-type:api-key',
          api_key: 'k',
        },
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.json).toHaveBeenCalledWith({
        error: 'invalid_grant',
        error_description: 'Rate limit exceeded (5/5 per minute)',
      });
      expect(res.set).toHaveBeenCalledWith('Retry-After', '60');
      expect(res.set).toHaveBeenCalledWith({
        'X-RateLimit-Limit': '5',
        'X-RateLimit-Remaining': '0',
      });
    });

    it('passes through an mfa_required HttpException body with its status', async () => {
      mockAuthService.handleTokenRequest.mockRejectedValue(
        new HttpException(
          {
            error: 'mfa_required',
            error_description: 'MFA verification is required',
            mfa_token: 'mfa-tok-123',
          },
          HttpStatus.UNAUTHORIZED,
        ),
      );

      await controller.token(
        realm,
        { grant_type: 'password', username: 'u', password: 'p' },
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'mfa_required',
        error_description: 'MFA verification is required',
        mfa_token: 'mfa-tok-123',
      });
      // mfa_required is not invalid_client — no WWW-Authenticate header.
      expect(res.set).not.toHaveBeenCalledWith(
        'WWW-Authenticate',
        expect.anything(),
      );
    });

    it('re-throws unexpected errors for the global filter to handle', async () => {
      const unexpected = new Error('database is on fire');
      mockAuthService.handleTokenRequest.mockRejectedValue(unexpected);

      await expect(
        controller.token(
          realm,
          { grant_type: 'password' },
          req as any,
          res as any,
        ),
      ).rejects.toThrow(unexpected);
      expect(res.json).not.toHaveBeenCalled();
    });

    it('sets the no-store / no-cache headers on every token response', async () => {
      mockAuthService.handleTokenRequest.mockResolvedValue({
        access_token: 'tok',
      });

      await controller.token(
        realm,
        { grant_type: 'client_credentials' },
        req as any,
        res as any,
      );

      expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(res.set).toHaveBeenCalledWith('Pragma', 'no-cache');
    });
  });

  describe('token - password grant deprecation (RFC 9745)', () => {
    const headers = () =>
      Object.fromEntries(
        res.set.mock.calls.map(([name, value]) => [name, value]),
      ) as Record<string, string>;

    it('sends Deprecation as a Structured Field Date for the 0.2.0 release date', async () => {
      mockAuthService.handleTokenRequest.mockResolvedValue({
        access_token: 'tok',
      });

      await controller.token(
        realm,
        { grant_type: 'password' },
        req as any,
        res as any,
      );

      const value = headers()['Deprecation'];
      expect(value).toMatch(/^@\d+$/);
      expect(value).toBe(PASSWORD_GRANT_DEPRECATION);
      expect(new Date(Number(value.slice(1)) * 1000).toISOString()).toBe(
        '2026-03-26T00:00:00.000Z',
      );
    });

    it('links to the docs that explain the deprecation, and sends no Warning or Sunset', async () => {
      mockAuthService.handleTokenRequest.mockResolvedValue({
        access_token: 'tok',
      });

      await controller.token(
        realm,
        { grant_type: 'password' },
        req as any,
        res as any,
      );

      expect(headers()['Link']).toBe(
        '<https://docs.idenplane.com/guides/authentication#password-grant-deprecated>; rel="deprecation"; type="text/html"',
      );
      expect(headers()).not.toHaveProperty('Warning');
      expect(headers()).not.toHaveProperty('Sunset');
    });

    it('announces the deprecation on a refused password grant too', async () => {
      mockAuthService.handleTokenRequest.mockRejectedValue(
        new OAuthTokenError('invalid_grant', 'Invalid user credentials'),
      );

      await controller.token(
        realm,
        { grant_type: 'password' },
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(headers()['Deprecation']).toBe(PASSWORD_GRANT_DEPRECATION);
      expect(headers()['Link']).toBe(PASSWORD_GRANT_DEPRECATION_LINK);
    });

    it.each(['client_credentials', 'authorization_code', 'refresh_token'])(
      'sends no Deprecation or Link for the %s grant',
      async (grant_type) => {
        mockAuthService.handleTokenRequest.mockResolvedValue({
          access_token: 'tok',
        });

        await controller.token(realm, { grant_type }, req as any, res as any);

        expect(headers()).not.toHaveProperty('Deprecation');
        expect(headers()).not.toHaveProperty('Link');
        expect(headers()).not.toHaveProperty('Warning');
      },
    );
  });
});
