import type { Realm, User } from '@prisma/client';
import {
  LoginFlowService,
  MFA_CHALLENGE_COOKIE,
} from './login-flow.service.js';
import { MFA_ENROLLMENT_COOKIE } from '../mfa/mfa.service.js';
import { SessionIssuer } from './session-issuer.service.js';
import { PostAuthService } from './post-auth.service.js';

describe('LoginFlowService', () => {
  const realm = { id: 'realm-1', name: 'test-realm' } as Realm;
  const user = { id: 'user-1', username: 'alice' } as User;
  const oauthParams = {
    response_type: 'code',
    client_id: 'app',
    redirect_uri: 'https://app.example/cb',
    scope: 'openid',
  };

  let loginService: { createLoginSession: jest.Mock };
  let oauthService: {
    validateAuthRequest: jest.Mock;
    authorizeWithUser: jest.Mock;
    checkTargets: jest.Mock;
  };
  let consentService: {
    authorizationDeclines: jest.Mock;
    consentedScopes: jest.Mock;
    storeConsentRequest: jest.Mock;
  };
  let eventsService: { recordLoginEvent: jest.Mock };
  let mfaService: {
    isMfaRequired: jest.Mock;
    isMfaEnabled: jest.Mock;
    createMfaChallenge: jest.Mock;
    createMfaEnrollment: jest.Mock;
  };
  let flow: LoginFlowService;
  let renderAuthorizationForm: jest.Mock;
  let res: { cookie: jest.Mock; redirect: jest.Mock };
  const req = { headers: { 'user-agent': 'jest' }, cookies: {} } as any;

  beforeEach(() => {
    loginService = { createLoginSession: jest.fn().mockResolvedValue('sso') };
    oauthService = {
      validateAuthRequest: jest
        .fn()
        .mockResolvedValue({ id: 'client-db-1', requireConsent: false }),
      checkTargets: jest.fn().mockResolvedValue({ resources: [] }),
      authorizeWithUser: jest
        .fn()
        .mockResolvedValue({ redirectUrl: 'https://app.example/cb?code=c' }),
    };
    consentService = {
      authorizationDeclines: jest.fn(),
      consentedScopes: jest.fn(),
      storeConsentRequest: jest.fn(),
    };
    eventsService = { recordLoginEvent: jest.fn() };
    mfaService = {
      isMfaRequired: jest.fn().mockResolvedValue(false),
      isMfaEnabled: jest.fn().mockResolvedValue(false),
      createMfaChallenge: jest.fn().mockResolvedValue('challenge'),
      createMfaEnrollment: jest.fn().mockResolvedValue('enrolment'),
    };
    renderAuthorizationForm = jest.fn();
    flow = new LoginFlowService(
      oauthService as any,
      eventsService as any,
      mfaService as any,
      new SessionIssuer(
        loginService as any,
        { resolve: jest.fn() } as any,
        { record: jest.fn().mockResolvedValue(undefined) } as any,
      ),
      new PostAuthService(oauthService as any, consentService as any),
      { renderAuthorizationForm } as never,
      loginService as never,
      {} as never,
    );
    res = { cookie: jest.fn(), redirect: jest.fn() };
  });

  describe('denyMfaAuthorization', () => {
    const deny = (response_mode: string, state: string) =>
      flow.denyMfaAuthorization(
        realm,
        {
          realmId: realm.id,
          userId: user.id,
          oauthParams: { ...oauthParams, response_mode, state },
        },
        res as never,
      );

    it.each(['query', 'fragment'])(
      'returns access_denied and the original state in %s mode',
      async (mode) => {
        const state = 'pending + & state';
        await deny(mode, state);
        expect(oauthService.validateAuthRequest).toHaveBeenCalledWith(realm, {
          ...oauthParams,
          response_mode: mode,
          state,
        });
        const url = new URL(res.redirect.mock.calls[0][1]);
        expect(url.origin + url.pathname).toBe(oauthParams.redirect_uri);
        const params =
          mode === 'query'
            ? url.searchParams
            : new URLSearchParams(url.hash.slice(1));
        expect(params.get('error')).toBe('access_denied');
        expect(params.get('error_description')).toBeTruthy();
        expect(params.get('state')).toBe(state);
        expect(params.has('code')).toBe(false);
        expect(loginService.createLoginSession).not.toHaveBeenCalled();
      },
    );

    it('honours form_post and an explicitly empty state', async () => {
      await deny('form_post', '');
      expect(renderAuthorizationForm).toHaveBeenCalledWith(res, realm, {
        url: oauthParams.redirect_uri,
        fields: {
          error: 'access_denied',
          error_description: expect.any(String),
          state: '',
        },
      });
      expect(res.redirect).not.toHaveBeenCalled();
    });

    it('keeps the browser local if the callback is no longer valid', async () => {
      oauthService.validateAuthRequest.mockRejectedValue(new Error('removed'));
      await deny('form_post', 'state');
      expect(res.redirect).toHaveBeenCalledWith('/realms/test-realm/login');
      expect(renderAuthorizationForm).not.toHaveBeenCalled();
    });
  });

  describe('continueAfterPrimaryAuth', () => {
    it('challenges a user who has TOTP, remembering the first factor', async () => {
      mfaService.isMfaEnabled.mockResolvedValue(true);
      mfaService.isMfaRequired.mockResolvedValue(true);

      await flow.continueAfterPrimaryAuth(
        realm,
        user,
        oauthParams,
        { primaryAmr: [] },
        req,
        res as any,
      );

      expect(mfaService.createMfaChallenge).toHaveBeenCalledWith(
        'user-1',
        'realm-1',
        oauthParams,
        undefined,
        [],
        false,
        undefined,
      );
      expect(res.cookie).toHaveBeenCalledWith(
        MFA_CHALLENGE_COOKIE,
        'challenge',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          maxAge: 300_000,
          path: '/realms/test-realm',
        }),
      );
      expect(res.redirect).toHaveBeenCalledWith('/realms/test-realm/totp');
      expect(loginService.createLoginSession).not.toHaveBeenCalled();
    });

    it('sends an un-enrolled user in an MFA-required realm to enrolment, with no session', async () => {
      mfaService.isMfaRequired.mockResolvedValue(true);

      await flow.continueAfterPrimaryAuth(
        realm,
        user,
        oauthParams,
        { primaryAmr: ['pwd'], rememberMe: true },
        req,
        res as any,
      );

      expect(mfaService.createMfaEnrollment).toHaveBeenCalledWith({
        userId: 'user-1',
        realmId: 'realm-1',
        oauthParams,
        rememberMe: true,
        primaryAmr: ['pwd'],
      });
      expect(res.cookie).toHaveBeenCalledWith(
        MFA_ENROLLMENT_COOKIE,
        'enrolment',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          maxAge: 900_000,
          path: '/realms/test-realm',
        }),
      );
      expect(res.redirect).toHaveBeenCalledWith(
        expect.stringContaining('/realms/test-realm/account/totp-setup'),
      );
      expect(loginService.createLoginSession).not.toHaveBeenCalled();
      expect(oauthService.authorizeWithUser).not.toHaveBeenCalled();
    });

    it('returns an enrolment failure to the validated callback in the requested mode', async () => {
      mfaService.isMfaRequired.mockResolvedValue(true);
      mfaService.createMfaEnrollment.mockRejectedValue(
        new Error('unavailable'),
      );
      await flow.continueAfterPrimaryAuth(
        realm,
        user,
        { ...oauthParams, state: 's', response_mode: 'fragment' },
        { primaryAmr: ['pwd'] },
        req,
        res as never,
      );
      expect(res.redirect).toHaveBeenCalledWith(
        302,
        'https://app.example/cb#error=unmet_authentication_requirements&state=s',
      );
      expect(loginService.createLoginSession).not.toHaveBeenCalled();
    });

    it('records a password-only sign-in', async () => {
      await flow.continueAfterPrimaryAuth(
        realm,
        user,
        oauthParams,
        { primaryAmr: ['pwd'] },
        req,
        res as any,
      );
      expect(eventsService.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'LOGIN',
          details: { acr: 'urn:idenplane:acr:password', amr: ['pwd'] },
        }),
      );
    });

    it('keeps the empty methods of a federated sign-in at the password level', async () => {
      await flow.continueAfterPrimaryAuth(
        realm,
        user,
        oauthParams,
        { primaryAmr: [] },
        req,
        res as any,
      );

      const context = {
        acr: 'urn:idenplane:acr:password',
        amr: [],
        authTime: expect.any(Date),
      };
      expect(eventsService.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'LOGIN',
          details: { acr: context.acr, amr: [] },
        }),
      );
      expect(loginService.createLoginSession).toHaveBeenCalledWith(
        realm,
        user,
        expect.any(String), // client IP
        'jest',
        undefined,
        context,
        { rememberMe: false },
      );
      // The code carries the auth_time the session was created with, so a
      // later prompt=none sign-in reports the same value.
      const sessionContext = loginService.createLoginSession.mock.calls[0][5];
      expect(oauthService.authorizeWithUser).toHaveBeenCalledWith(
        realm,
        user,
        oauthParams,
        { ...context, authTime: sessionContext.authTime },
      );
      expect(res.redirect).toHaveBeenCalledWith(
        302,
        'https://app.example/cb?code=c',
      );
    });
  });

  it.each(['totp', 'recovery'] as const)(
    'records password plus %s with the same otp AMR as the code',
    async (factor) => {
      await flow.completeMfa(
        realm,
        user,
        {
          userId: user.id,
          realmId: realm.id,
          oauthParams,
          primaryAmr: ['pwd'],
        },
        factor,
        req,
        res as any,
      );
      const details = { acr: 'urn:idenplane:acr:mfa', amr: ['pwd', 'otp'] };
      expect(eventsService.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'LOGIN', clientId: 'app', details }),
      );
      expect(oauthService.authorizeWithUser).toHaveBeenCalledWith(
        realm,
        user,
        oauthParams,
        expect.objectContaining(details),
      );
    },
  );

  it('records a passkey-only sign-in at the WebAuthn level', async () => {
    const details = { acr: 'urn:idenplane:acr:webauthn', amr: ['hwk'] };
    await flow.finishLogin(realm, user, oauthParams, req, res as any, details);
    expect(eventsService.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'LOGIN', clientId: 'app', details }),
    );
  });

  describe('a login bound to a custom flow', () => {
    const ENV = 'AUTH_FLOW_RUNTIME_ENABLED';
    let previous: string | undefined;

    beforeEach(() => {
      previous = process.env[ENV];
      process.env[ENV] = 'true';
    });
    afterEach(() => {
      if (previous === undefined) delete process.env[ENV];
      else process.env[ENV] = previous;
    });

    const boundFlow = () =>
      new LoginFlowService(
        oauthService as any,
        eventsService as any,
        mfaService as any,
        new SessionIssuer(
          loginService as any,
          {
            resolve: jest.fn().mockResolvedValue({
              kind: 'bound',
              flow: { id: 'f', version: 1 },
            }),
          } as any,
          { record: jest.fn().mockResolvedValue(undefined) } as any,
        ),
        new PostAuthService(oauthService as any, consentService as any),
        { renderAuthorizationForm: jest.fn() } as never,
        loginService as never,
        {} as never,
      );

    it('refuses a built-in (e.g. federated) sign-in before any second factor is challenged', async () => {
      mfaService.isMfaEnabled.mockResolvedValue(true);
      await expect(
        boundFlow().continueAfterPrimaryAuth(
          realm,
          user,
          oauthParams,
          { primaryAmr: [] },
          req,
          res as any,
        ),
      ).rejects.toMatchObject({ status: 403 });
      expect(mfaService.createMfaChallenge).not.toHaveBeenCalled();
      expect(mfaService.createMfaEnrollment).not.toHaveBeenCalled();
      expect(loginService.createLoginSession).not.toHaveBeenCalled();
      expect(res.cookie).not.toHaveBeenCalled();
    });
  });

  describe('completeLogin', () => {
    const mfa = { acr: 'urn:idenplane:acr:mfa', amr: ['otp'] };

    it('validates the OAuth request before creating the session', async () => {
      oauthService.validateAuthRequest.mockRejectedValue(
        new Error('Invalid redirect_uri'),
      );

      await expect(
        flow.completeLogin(realm, user, oauthParams, req, res as any, mfa),
      ).rejects.toThrow('Invalid redirect_uri');
      expect(loginService.createLoginSession).not.toHaveBeenCalled();
    });

    it('records the login and keeps the session cookie for "remember me"', async () => {
      // The cookie lasts as long as the remembered session (30 days here).
      const rememberRealm = {
        ...realm,
        refreshTokenLifespan: 1800,
        ssoSessionMaxLifespanRememberMe: 30 * 24 * 60 * 60,
      } as Realm;
      await flow.completeLogin(
        rememberRealm,
        user,
        oauthParams,
        req,
        res as any,
        mfa,
        { rememberMe: true },
      );

      expect(eventsService.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', clientId: 'app' }),
      );
      expect(res.cookie).toHaveBeenCalledWith(
        'IDENPLANE_SESSION',
        'sso',
        expect.objectContaining({ maxAge: 30 * 24 * 60 * 60 * 1000 }),
      );
    });

    it.each([true, false])(
      'keeps previously declined defaults out of a fresh sign-in with requireConsent=%s',
      async (required) => {
        oauthService.validateAuthRequest.mockResolvedValue({
          id: 'client-db-1',
          clientId: 'app',
          requireConsent: required,
        });
        consentService.authorizationDeclines.mockResolvedValue({
          excluded: new Set(['reports']),
          required: new Set(['openid']),
        });
        oauthService.checkTargets.mockResolvedValue({
          scope: 'openid reports',
          resources: [],
        });
        consentService.consentedScopes.mockResolvedValue(['openid']);
        await flow.completeLogin(
          realm,
          user,
          oauthParams,
          req,
          res as never,
          mfa,
        );
        expect(consentService.storeConsentRequest).not.toHaveBeenCalled();
        expect(oauthService.authorizeWithUser).toHaveBeenCalledWith(
          realm,
          user,
          oauthParams,
          expect.objectContaining({ approvedScopes: ['openid'], acr: mfa.acr }),
        );
      },
    );

    it('allows new scopes on a fresh sign-in without mandatory consent, filtering only the refused default', async () => {
      const params = { ...oauthParams, scope: 'openid email' };
      consentService.authorizationDeclines.mockResolvedValue({
        excluded: new Set(['reports']),
        required: new Set(['openid']),
      });
      oauthService.checkTargets.mockResolvedValue({
        scope: 'openid email reports',
        resources: [],
      });
      await flow.completeLogin(realm, user, params, req, res as never, mfa);
      expect(consentService.consentedScopes).not.toHaveBeenCalled();
      expect(consentService.storeConsentRequest).not.toHaveBeenCalled();
      expect(oauthService.authorizeWithUser).toHaveBeenCalledWith(
        realm,
        user,
        params,
        expect.objectContaining({ approvedScopes: ['openid', 'email'] }),
      );
    });

    it.each(['invalid_target', 'access_denied'])(
      'asks again on fresh login if a remembered choice would cause %s',
      async (error) => {
        consentService.authorizationDeclines.mockResolvedValue({
          excluded: new Set(['reports']),
          required: new Set(['openid']),
        });
        consentService.storeConsentRequest.mockResolvedValue('retry');
        const params = { ...oauthParams, scope: 'openid reports' };
        oauthService.checkTargets
          .mockResolvedValueOnce({ scope: params.scope, resources: [] })
          .mockResolvedValueOnce({ error });
        await flow.completeLogin(realm, user, params, req, res as never, mfa);
        expect(oauthService.checkTargets).toHaveBeenLastCalledWith(
          realm,
          expect.objectContaining({ id: 'client-db-1' }),
          params,
          ['openid'],
        );
        expect(consentService.storeConsentRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            scopes: ['openid', 'reports'],
            oauthParams: params,
          }),
        );
        expect(res.redirect).toHaveBeenCalledWith(
          302,
          '/realms/test-realm/consent?req=retry',
        );
        expect(oauthService.authorizeWithUser).not.toHaveBeenCalled();
      },
    );

    it.each([
      {
        scope: 'openid reports',
        approved: ['openid'],
        error: 'consent_required',
      },
      { scope: 'reports', approved: [], error: 'access_denied' },
    ])(
      'returns $error without issuing a code for a silent fresh login',
      async ({ scope, approved, error }) => {
        consentService.authorizationDeclines.mockResolvedValue({
          excluded: new Set(['reports']),
          required: new Set(['openid']),
        });
        oauthService.checkTargets
          .mockResolvedValueOnce({ scope, resources: [] })
          .mockResolvedValueOnce(
            approved.length
              ? { error: 'invalid_target' }
              : { resources: [], scope: '' },
          );
        await flow.completeLogin(
          realm,
          user,
          { ...oauthParams, scope, prompt: 'none', state: 's' },
          req,
          res as never,
          mfa,
        );
        const url = new URL(res.redirect.mock.calls[0][1]);
        expect(url.searchParams.get('error')).toBe(error);
        expect(url.searchParams.get('state')).toBe('s');
        expect(consentService.storeConsentRequest).not.toHaveBeenCalled();
        expect(oauthService.authorizeWithUser).not.toHaveBeenCalled();
      },
    );

    it('continues a fresh sign-in for a previously granted empty scope list', async () => {
      oauthService.validateAuthRequest.mockResolvedValue({
        id: 'client-db-1',
        clientId: 'app',
        requireConsent: true,
      });
      consentService.consentedScopes.mockResolvedValue([]);
      const params = { ...oauthParams, scope: '' };
      await flow.completeLogin(realm, user, params, req, res as never, mfa);
      expect(oauthService.authorizeWithUser).toHaveBeenCalledWith(
        realm,
        user,
        params,
        expect.objectContaining({ approvedScopes: [] }),
      );
    });

    it('shows the consent screen, carrying the satisfied level across it', async () => {
      oauthService.validateAuthRequest.mockResolvedValue({
        id: 'client-db-1',
        clientId: 'app',
        name: 'App',
        requireConsent: true,
      });
      oauthService.checkTargets.mockResolvedValue({
        scope: 'openid reports',
        resources: [],
      });
      consentService.consentedScopes.mockResolvedValue(null);
      consentService.storeConsentRequest.mockResolvedValue('req-1');

      await flow.completeLogin(realm, user, oauthParams, req, res as any, mfa);

      expect(consentService.storeConsentRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          scopes: ['openid', 'reports'],
          satisfiedAcr: mfa.acr,
          amr: mfa.amr,
        }),
      );
      expect(res.redirect).toHaveBeenCalledWith(
        302,
        '/realms/test-realm/consent?req=req-1',
      );
      expect(oauthService.authorizeWithUser).not.toHaveBeenCalled();
    });

    it('goes to the account page when there is no OAuth request', async () => {
      await flow.completeLogin(realm, user, {}, req, res as any, mfa);

      expect(oauthService.validateAuthRequest).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        302,
        '/realms/test-realm/account',
      );
    });
  });

  it('records the first factor plus otp once TOTP completes a sign-in', () => {
    expect(LoginFlowService.amrWithOtp(['pwd'])).toEqual(['pwd', 'otp']);
    expect(LoginFlowService.amrWithOtp([])).toEqual(['otp']);
    // Challenges created before the first factor was recorded were passwords.
    expect(LoginFlowService.amrWithOtp(undefined)).toEqual(['pwd', 'otp']);
  });
});
