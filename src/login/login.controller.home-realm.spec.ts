import { CsrfService } from '../common/csrf/csrf.service.js';
import { UnauthorizedException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import type { Request, Response } from 'express';
import { LoginController } from './login.controller.js';
import type { LoginDto } from './dto/login.dto.js';

/**
 * Home-realm discovery on the hosted sign-in page: an address in an
 * organization's verified domain (typed, or as login_hint) and a
 * kc_idp_hint go to the broker; everything else is the page and the
 * password sign-in as before. OrganizationHomeRealmService is a stub.
 */
describe('LoginController home-realm discovery', () => {
  let loginService: { validateCredentials: jest.Mock };
  let themeRender: { render: jest.Mock };
  let homeRealm: {
    managedIdentityProviderAliases: jest.Mock;
    isActive: jest.Mock;
    identityProviderFor: jest.Mock;
    identityProviderByHint: jest.Mock;
    autoAssignUserByEmailDomain: jest.Mock;
  };
  let events: { recordLoginEvent: jest.Mock };
  let controller: LoginController;

  const realm = {
    id: 'realm-1',
    name: 'acme',
    registrationAllowed: false,
    webAuthnEnabled: false,
    captchaOnLogin: false,
  } as Realm;

  const req = () =>
    ({
      cookies: { csrf: 'csrf-token' },
      headers: { 'user-agent': 'jest' },
      socket: { remoteAddress: '203.0.113.9' },
      ip: '203.0.113.9',
    }) as unknown as Request;
  const res = () =>
    ({
      cookie: jest.fn(),
      redirect: jest.fn(),
      status: jest.fn(),
    }) as unknown as Response & { redirect: jest.Mock };

  const OAUTH = {
    client_id: 'web',
    redirect_uri: 'https://app.example.com/cb',
    response_type: 'code',
    scope: 'openid email',
    state: 'xyz',
    code_challenge: 'abc',
    code_challenge_method: 'S256',
  };

  /** The redirect target of `response`, parsed. */
  const redirectOf = (response: { redirect: jest.Mock }) => {
    const call = response.redirect.mock.calls[0] as unknown[];
    const target = call[call.length - 1] as string;
    return new URL(target, 'https://idp.example.com');
  };

  beforeEach(() => {
    loginService = { validateCredentials: jest.fn() };
    themeRender = { render: jest.fn() };
    homeRealm = {
      managedIdentityProviderAliases: jest.fn().mockResolvedValue([]),
      isActive: jest.fn().mockResolvedValue(true),
      identityProviderFor: jest.fn().mockResolvedValue(null),
      identityProviderByHint: jest.fn().mockResolvedValue(null),
      autoAssignUserByEmailDomain: jest.fn().mockResolvedValue([]),
    };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    const prisma = {
      identityProvider: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const csrfService = {
      formToken: CsrfService.prototype.formToken,
      refreshFormToken: CsrfService.prototype.refreshFormToken,
      isToken: () => false,
      assertValid: CsrfService.prototype.assertValid,
      generateToken: () => 'csrf-token',
      cookieName: () => 'csrf',
      validate: () => true,
    };
    const config = { get: (_key: string, fallback?: string) => fallback };
    const flowRuntime = {
      showLoginPage: jest.fn().mockResolvedValue(false),
      dispatch: jest.fn().mockResolvedValue(false),
    };
    const any = {} as any;
    controller = new LoginController(
      loginService as any,
      any, // oauthService
      any, // consentService
      any, // verificationService
      { isConfigured: () => Promise.resolve(true) } as any, // emailService
      prisma as any,
      any, // crypto
      config as any,
      any, // passwordPolicyService
      any, // mfaService
      themeRender as any,
      any, // themeEmail
      events as any,
      any, // customAttributesService
      csrfService as any,
      any, // loginFlow
      any, // smsOtp
      any, // primaryAuthGates
      any, // secondFactorVerifier
      flowRuntime as any,
      any, // captcha
      any, // passwords
      any, // sessions
      { isRequired: jest.fn(), isRequiredFor: jest.fn() } as any,
      homeRealm as any,
      any, // registration
    );
  });

  describe('POST login', () => {
    const body = (over: Record<string, string> = {}) =>
      ({
        username: 'bob@corp.example',
        password: '',
        _csrf: 'csrf-token',
        ...OAUTH,
        ...over,
      }) as unknown as LoginDto;

    it('sends an address in a routed domain to the broker, with the request and the address, and checks no password', async () => {
      homeRealm.identityProviderFor.mockResolvedValue('corp-okta');
      const response = res();
      await controller.handleLogin(realm, body(), req(), response);

      expect(homeRealm.identityProviderFor).toHaveBeenCalledWith(
        'realm-1',
        'bob@corp.example',
      );
      const url = redirectOf(response);
      expect(url.pathname).toBe('/realms/acme/broker/corp-okta/login');
      expect(url.searchParams.get('client_id')).toBe('web');
      expect(url.searchParams.get('redirect_uri')).toBe(
        'https://app.example.com/cb',
      );
      expect(url.searchParams.get('code_challenge')).toBe('abc');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('state')).toBe('xyz');
      expect(url.searchParams.get('login_hint')).toBe('bob@corp.example');
      expect(loginService.validateCredentials).not.toHaveBeenCalled();
    });

    it('routes even when a password was typed (it is not checked)', async () => {
      homeRealm.identityProviderFor.mockResolvedValue('corp-okta');
      const response = res();
      await controller.handleLogin(
        realm,
        body({ password: 'secret' }),
        req(),
        response,
      );
      expect(redirectOf(response).pathname).toBe(
        '/realms/acme/broker/corp-okta/login',
      );
      expect(loginService.validateCredentials).not.toHaveBeenCalled();
    });

    it('takes the password path, with the same answer as before, for an address that is not routed', async () => {
      loginService.validateCredentials.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      const response = res();
      await controller.handleLogin(
        realm,
        body({ username: 'eve@elsewhere.example' }),
        req(),
        response,
      );
      expect(loginService.validateCredentials).toHaveBeenCalled();
      const url = redirectOf(response);
      expect(url.pathname).toBe('/realms/acme/login');
      expect(url.searchParams.get('error')).toBe('Invalid credentials');
    });

    it('does not route without an authorization request (the broker needs one)', async () => {
      homeRealm.identityProviderFor.mockResolvedValue('corp-okta');
      loginService.validateCredentials.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      const response = res();
      await controller.handleLogin(
        realm,
        body({ client_id: '', redirect_uri: '' }),
        req(),
        response,
      );
      expect(loginService.validateCredentials).toHaveBeenCalled();
      expect(redirectOf(response).pathname).toBe('/realms/acme/login');
    });
  });

  describe('GET login', () => {
    it('sends a login_hint in a routed domain to the broker', async () => {
      homeRealm.identityProviderFor.mockResolvedValue('corp-okta');
      const response = res();
      await controller.showLoginForm(
        realm,
        { ...OAUTH, login_hint: 'bob@corp.example' },
        req(),
        response,
      );
      const url = redirectOf(response);
      expect(url.pathname).toBe('/realms/acme/broker/corp-okta/login');
      expect(url.searchParams.get('login_hint')).toBe('bob@corp.example');
      expect(themeRender.render).not.toHaveBeenCalled();
    });

    it('sends a kc_idp_hint naming an enabled provider to the broker, before the login_hint', async () => {
      homeRealm.identityProviderByHint.mockResolvedValue('google');
      homeRealm.identityProviderFor.mockResolvedValue('corp-okta');
      const response = res();
      await controller.showLoginForm(
        realm,
        { ...OAUTH, kc_idp_hint: 'google', login_hint: 'bob@corp.example' },
        req(),
        response,
      );
      expect(homeRealm.identityProviderByHint).toHaveBeenCalledWith(
        'realm-1',
        'google',
      );
      expect(redirectOf(response).pathname).toBe(
        '/realms/acme/broker/google/login',
      );
    });

    it('renders the page for hints that route nowhere, and lets the password be left empty', async () => {
      const response = res();
      await controller.showLoginForm(
        realm,
        { ...OAUTH, kc_idp_hint: 'nope', login_hint: 'eve@elsewhere.example' },
        req(),
        response,
      );
      expect(response.redirect).not.toHaveBeenCalled();
      const vars = themeRender.render.mock.calls[0][4] as Record<
        string,
        unknown
      >;
      expect(vars['organizationSso']).toBe(true);
      expect(vars['login_hint']).toBe('eve@elsewhere.example');
    });

    it('keeps the password required while no organization routes by domain', async () => {
      homeRealm.isActive.mockResolvedValue(false);
      await controller.showLoginForm(realm, { ...OAUTH }, req(), res());
      const vars = themeRender.render.mock.calls[0][4] as Record<
        string,
        unknown
      >;
      expect(vars['organizationSso']).toBe(false);
    });

    it('does not route again after a failed attempt (error=...)', async () => {
      homeRealm.identityProviderFor.mockResolvedValue('corp-okta');
      const response = res();
      await controller.showLoginForm(
        realm,
        { ...OAUTH, login_hint: 'bob@corp.example', error: 'x' },
        req(),
        response,
      );
      expect(response.redirect).not.toHaveBeenCalled();
      expect(homeRealm.identityProviderFor).not.toHaveBeenCalled();
    });
  });
});
