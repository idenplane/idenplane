import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { BrokerController } from './broker.controller.js';
import { BrokerService, type BrokerState } from './broker.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { serverText } from '../theme/server-messages.js';
import type { Realm } from '@prisma/client';

describe('BrokerController', () => {
  let controller: BrokerController;
  let brokerService: {
    initiateLogin: jest.Mock;
    handleCallback: jest.Mock;
    readState: jest.Mock;
    assertLoginBrowser: jest.Mock;
    oauthParamsOf: BrokerService['oauthParamsOf'];
    fetchExternalIdentity?: jest.Mock;
    completeAccountLink?: jest.Mock;
  };
  let themeRender: { render: jest.Mock };
  let loginFlow: { continueAfterPrimaryAuth: jest.Mock };
  let flowRuntime: { startSocial: jest.Mock; dispatch: jest.Mock };

  const realm = { id: 'realm-1', name: 'test-realm' } as Realm;

  beforeEach(() => {
    brokerService = {
      initiateLogin: jest.fn(),
      handleCallback: jest.fn(),
      assertLoginBrowser: jest.fn(),
      oauthParamsOf: BrokerService.prototype.oauthParamsOf,
      readState: jest.fn().mockResolvedValue({
        realmId: 'realm-1',
        alias: 'google',
        clientId: 'my-app',
        redirectUri: 'http://localhost/callback',
      }),
    };
    themeRender = { render: jest.fn() };
    loginFlow = { continueAfterPrimaryAuth: jest.fn() };
    // No custom-flow login in progress: the built-in federated sign-in.
    flowRuntime = {
      startSocial: jest.fn().mockResolvedValue(false),
      dispatch: jest.fn(),
    };
    controller = new BrokerController(
      brokerService as any,
      themeRender as any,
      loginFlow as any,
      flowRuntime as any,
      {} as any,
      {} as any,
    );
  });

  describe('login', () => {
    it('should initiate login and redirect to external provider', async () => {
      const redirectUrl =
        'https://accounts.google.com/auth?client_id=gid&state=abc';
      brokerService.initiateLogin.mockResolvedValue({
        redirectUrl,
        browserCookie: 'browser-handle',
      });

      const res = { redirect: jest.fn(), cookie: jest.fn() };
      const query = {
        client_id: 'my-app',
        redirect_uri: 'http://localhost/callback',
        scope: 'openid',
        state: 'abc',
        nonce: 'xyz',
        code_challenge: 'challenge-abc',
        code_challenge_method: 'S256',
      };

      await controller.login(
        realm,
        'google',
        query.client_id,
        query.redirect_uri,
        query.scope,
        query.state,
        query.nonce,
        query.code_challenge,
        query.code_challenge_method,
        {} as any,
        res as any,
      );

      expect(brokerService.initiateLogin).toHaveBeenCalledWith(
        realm,
        'google',
        {
          client_id: 'my-app',
          redirect_uri: 'http://localhost/callback',
          scope: 'openid',
          state: 'abc',
          nonce: 'xyz',
          code_challenge: 'challenge-abc',
          code_challenge_method: 'S256',
        },
        undefined,
      );
      expect(res.cookie).toHaveBeenCalledWith(
        'IDENPLANE_BROKER_LOGIN',
        'browser-handle',
        {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/realms/test-realm/broker/google',
          maxAge: 600_000,
        },
      );
      expect(res.redirect).toHaveBeenCalledWith(302, redirectUrl);
    });

    it.each([
      [0, 1],
      [1, 0],
    ])(
      'finishes two tabs in order %i, %i with the same browser handle',
      async (first, second) => {
        const signingKey = {
          privateKey: 'private',
          publicKey: 'public',
          kid: 'key',
          algorithm: 'RS256',
        };
        const states = new Map<string, BrokerState>();
        const service = new BrokerService(
          {
            activeSigningKey: async () => signingKey,
            verificationKey: async () => signingKey,
          } as any,
          {} as any,
          {
            signJwt: async (payload: BrokerState) => {
              const state = `tab-${states.size}`;
              states.set(state, payload);
              return state;
            },
            verifyJwt: async (state: string) => states.get(state),
          } as any,
          {
            findByAlias: async () => ({
              enabled: true,
              alias: 'google',
              providerType: 'oidc',
              authorizationUrl: 'https://idp.example.test/auth',
            }),
          } as any,
          new CryptoService(),
          {} as any,
        );
        const handleCallback = jest
          .spyOn(service, 'handleCallback')
          .mockResolvedValue({
            user: { id: 'user-1', enabled: true } as any,
            oauthParams: {},
          });
        const broker = new BrokerController(
          service,
          themeRender as any,
          loginFlow as any,
          flowRuntime as any,
          {} as any,
          {} as any,
        );
        const cookies: Record<string, string> = {};
        const req = { cookies };
        const res = {
          cookie: jest.fn((name: string, value: string) => {
            cookies[name] = value;
          }),
          clearCookie: jest.fn((name: string) => {
            delete cookies[name];
          }),
          redirect: jest.fn(),
          status: jest.fn().mockReturnThis(),
        };

        for (let tab = 0; tab < 2; tab++) {
          await broker.login(
            realm,
            'google',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            req as any,
            res as any,
          );
        }
        const [firstCookie, secondCookie] = res.cookie.mock.calls;
        expect(secondCookie).toEqual(firstCookie);
        expect(states.get('tab-0')?.upstream?.v).not.toBe(
          states.get('tab-1')?.upstream?.v,
        );

        for (const tab of [first, second]) {
          await broker.callback(
            realm,
            'google',
            `code-${tab}`,
            `tab-${tab}`,
            req as any,
            res as any,
          );
        }
        expect(handleCallback.mock.calls.map(([, , code]) => code)).toEqual([
          `code-${first}`,
          `code-${second}`,
        ]);
        expect(loginFlow.continueAfterPrimaryAuth).toHaveBeenCalledTimes(2);
        expect(themeRender.render).not.toHaveBeenCalled();
        expect(res.clearCookie).not.toHaveBeenCalled();
      },
    );
  });

  describe('callback', () => {
    const oauthParams = {
      response_type: 'code',
      client_id: 'my-app',
      redirect_uri: 'http://localhost/callback',
    };
    const browserRequest = {
      cookies: { IDENPLANE_BROKER_LOGIN: 'browser-handle' },
    };
    const response = () => ({
      redirect: jest.fn(),
      status: jest.fn().mockReturnThis(),
      clearCookie: jest.fn(),
    });

    it('finishes the federated sign-in through the shared login flow', async () => {
      const user = { id: 'user-1', enabled: true };
      brokerService.handleCallback.mockResolvedValue({ user, oauthParams });

      const req = browserRequest;
      const res = response();

      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state-123',
        req as any,
        res as any,
      );

      expect(brokerService.assertLoginBrowser).toHaveBeenCalledWith(
        expect.objectContaining({ alias: 'google' }),
        'browser-handle',
      );
      expect(res.clearCookie).not.toHaveBeenCalled();
      expect(brokerService.handleCallback).toHaveBeenCalledWith(
        realm,
        'google',
        'ext-code',
        expect.objectContaining({ alias: 'google' }),
      );
      // Same path as a password sign-in, so MFA policy, session, consent and
      // the code are all applied; the external methods are not known.
      expect(loginFlow.continueAfterPrimaryAuth).toHaveBeenCalledWith(
        realm,
        user,
        oauthParams,
        { primaryAmr: [] },
        req,
        res,
      );
      expect(themeRender.render).not.toHaveBeenCalled();
      expect(flowRuntime.dispatch).not.toHaveBeenCalled();
    });

    it('renders a themed refusal before exchanging code in another browser', async () => {
      brokerService.assertLoginBrowser.mockImplementation(() => {
        throw new ForbiddenException(serverText('msgBrokerOtherBrowser'));
      });
      const req = {};
      const res = response();

      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state-123',
        req as any,
        res as any,
      );

      expect(brokerService.handleCallback).not.toHaveBeenCalled();
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(themeRender.render).toHaveBeenCalledWith(
        res,
        realm,
        'login',
        'error',
        expect.objectContaining({
          errorMessage: serverText('msgBrokerOtherBrowser'),
        }),
        req,
      );
    });

    it('returns to the original sign-in request after a provider cancellation', async () => {
      brokerService.readState.mockResolvedValue({
        realmId: realm.id,
        alias: 'google',
        clientId: 'my-app',
        redirectUri: 'http://localhost/callback',
        scope: 'openid email',
        state: 'client&state',
        nonce: 'client-nonce',
        codeChallenge: 'challenge',
        codeChallengeMethod: 'S256',
      });
      const req = {
        ...browserRequest,
        query: {
          error: 'access_denied',
          error_description: 'Untrusted detail',
        },
      };
      const res = response();

      await controller.callback(
        realm,
        'google',
        '',
        'state-123',
        req as any,
        res as any,
      );

      expect(brokerService.handleCallback).not.toHaveBeenCalled();
      expect(res.clearCookie).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      const data = themeRender.render.mock.calls[0][4];
      expect(data.errorMessage).toBe(serverText('msgIdpCancelled'));
      const back = new URL(data.backUrl, 'https://idenplane.test');
      expect(back.pathname).toBe('/realms/test-realm/login');
      expect(Object.fromEntries(back.searchParams)).toEqual({
        ...oauthParams,
        scope: 'openid email',
        state: 'client&state',
        nonce: 'client-nonce',
        code_challenge: 'challenge',
        code_challenge_method: 'S256',
      });
    });

    it('sends a callback a flow step started back into the flow runtime', async () => {
      const flow = { txn: 'txn-1', step: 'social', nonce: 'n' };
      brokerService.readState.mockResolvedValue({
        realmId: 'realm-1',
        alias: 'google',
        flow,
      });
      flowRuntime.dispatch.mockResolvedValue(true);
      const req = {};
      const res = { redirect: jest.fn(), status: jest.fn().mockReturnThis() };

      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state-123',
        req as any,
        res as any,
      );

      expect(flowRuntime.dispatch).toHaveBeenCalledWith(
        realm,
        { endpoint: 'social', alias: 'google', code: 'ext-code', flow },
        req,
        res,
      );
      expect(brokerService.handleCallback).not.toHaveBeenCalled();
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
    });

    it('refuses a flow callback in a browser without that sign-in', async () => {
      brokerService.readState.mockResolvedValue({
        realmId: 'realm-1',
        alias: 'google',
        flow: { txn: 'txn-1', step: 'social', nonce: 'n' },
      });
      flowRuntime.dispatch.mockResolvedValue(false);
      const req = {};
      const res = { redirect: jest.fn(), status: jest.fn().mockReturnThis() };

      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state-123',
        req as any,
        res as any,
      );

      expect(res.status).toHaveBeenCalledWith(403);
      expect(brokerService.handleCallback).not.toHaveBeenCalled();
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
    });

    it('refuses a disabled account', async () => {
      brokerService.handleCallback.mockResolvedValue({
        user: { id: 'user-1', enabled: false },
        oauthParams,
      });

      const req = browserRequest;
      const res = response();

      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state-123',
        req as any,
        res as any,
      );

      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(themeRender.render).toHaveBeenCalledWith(
        res,
        realm,
        'login',
        'error',
        expect.objectContaining({ errorMessage: 'This account is disabled.' }),
        req,
      );
    });

    it('should render a themed error page (not raw JSON) when federation fails', async () => {
      brokerService.handleCallback.mockRejectedValue(
        new UnauthorizedException(
          'No matching user found and identity provider is configured as link-only',
        ),
      );

      const req = browserRequest;
      const res = response();

      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state-123',
        req as any,
        res as any,
      );

      expect(res.redirect).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(themeRender.render).toHaveBeenCalledWith(
        res,
        realm,
        'login',
        'error',
        expect.objectContaining({
          errorTitle: 'Sign-in failed',
          errorMessage:
            'No matching user found and identity provider is configured as link-only',
        }),
        req,
      );
    });
  });

  describe('account linking callback', () => {
    const idp = { id: 'idp-1', alias: 'google', displayName: 'Google' };
    const identity = { idp, external: { sub: 'google-sub-1' } };
    const link = {
      userId: 'user-1',
      session: 'sess-hash',
      nonce: 'nonce-hash',
    };
    const res = () => ({
      redirect: jest.fn(),
      clearCookie: jest.fn(),
      status: jest.fn().mockReturnThis(),
    });
    const req = {
      cookies: { IDENPLANE_IDP_LINK: 'link-nonce' },
      headers: {},
      socket: { remoteAddress: '203.0.113.7' },
    };

    beforeEach(() => {
      brokerService.readState.mockResolvedValue({
        realmId: 'realm-1',
        alias: 'google',
        link,
        upstream: { v: 'verifier' },
      });
      brokerService.fetchExternalIdentity = jest
        .fn()
        .mockResolvedValue(identity);
      brokerService.completeAccountLink = jest.fn().mockResolvedValue({
        ok: true,
        provider: 'Google',
        alreadyLinked: false,
      });
    });

    it('links the account and returns to the linked accounts page, never signing in', async () => {
      const r = res();
      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state',
        req as any,
        r as any,
      );

      expect(brokerService.fetchExternalIdentity).toHaveBeenCalledWith(
        realm,
        'google',
        'ext-code',
        { v: 'verifier' },
      );
      expect(brokerService.completeAccountLink).toHaveBeenCalledWith(
        realm,
        expect.objectContaining({ link }),
        identity,
        'link-nonce',
        expect.any(Object),
      );
      expect(r.clearCookie).toHaveBeenCalledWith(
        'IDENPLANE_IDP_LINK',
        expect.objectContaining({ path: '/realms/test-realm/broker/google' }),
      );
      expect(decodeURIComponent(r.redirect.mock.calls[0][0])).toBe(
        '/realms/test-realm/account/linked-accounts?success=Google has been linked to your account.',
      );
      expect(brokerService.handleCallback).not.toHaveBeenCalled();
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
    });

    it('says why a link was refused', async () => {
      brokerService.completeAccountLink!.mockResolvedValue({
        ok: false,
        reason: 'other_user',
        provider: 'Google',
      });
      const r = res();
      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state',
        req as any,
        r as any,
      );
      expect(decodeURIComponent(r.redirect.mock.calls[0][0])).toBe(
        '/realms/test-realm/account/linked-accounts?error=That Google account is already linked to another user.',
      );
    });

    it('sends the browser to sign in when the session ended', async () => {
      brokerService.completeAccountLink!.mockResolvedValue({
        ok: false,
        reason: 'session',
        provider: 'Google',
      });
      const r = res();
      await controller.callback(
        realm,
        'google',
        'ext-code',
        'state',
        req as any,
        r as any,
      );
      expect(r.redirect.mock.calls[0][0]).toMatch(
        /^\/realms\/test-realm\/login\?error=/,
      );
    });

    it('renders an error page when the provider sent no code', async () => {
      const r = res();
      await controller.callback(
        realm,
        'google',
        '' as any,
        'state',
        req as any,
        r as any,
      );
      expect(brokerService.fetchExternalIdentity).not.toHaveBeenCalled();
      expect(themeRender.render).toHaveBeenCalled();
    });
  });
});
