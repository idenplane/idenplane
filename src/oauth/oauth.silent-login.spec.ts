import { BadRequestException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { OAuthController } from './oauth.controller.js';
import { ConsentService } from '../consent/consent.service.js';
import { createMockPrismaService } from '../prisma/prisma.mock.js';
import {
  ACR_PASSWORD,
  ACR_MFA,
  ACR_WEBAUTHN,
} from '../step-up/step-up.service.js';

describe('OIDC silent authorization decisions', () => {
  const realm = { id: 'realm-1', name: 'test' } as Realm;
  const redirectUri = 'https://app.example/second-callback?tenant=one';
  const user = { id: 'user-1' };
  let controller: OAuthController;
  let startMfa: jest.Mock;
  let isMfaEnabled: jest.Mock;
  let isMfaPolicyRequired: jest.Mock;
  let oauth: {
    validateAuthRequest: jest.Mock;
    checkTargets: jest.Mock;
    authorizeWithUser: jest.Mock;
  };
  let login: { sessionForAuthorization: jest.Mock };
  let consent: {
    authorizationDeclines: jest.Mock;
    consentedScopes: jest.Mock;
    storeConsentRequest: jest.Mock;
  };
  let stepUp: {
    getLoginSessionAcr: jest.Mock;
    getRiskRequiredAcr: jest.Mock;
    satisfiesAcr: jest.Mock;
    getAcrStrength: jest.Mock;
  };
  let theme: { render: jest.Mock };
  let client: {
    id: string;
    clientId: string;
    redirectUris: string[];
    requireConsent: boolean;
    requiredAcr: string | null;
  };
  let req: { cookies: Record<string, string> };
  let res: { status: jest.Mock; redirect: jest.Mock };
  let query: Record<string, string>;
  const strength = (acr: string) =>
    ({ [ACR_PASSWORD]: 1, [ACR_MFA]: 2, [ACR_WEBAUTHN]: 3 })[acr] ?? 0;

  beforeEach(() => {
    client = {
      id: 'client-1',
      clientId: 'app',
      redirectUris: ['https://app.example/first-callback', redirectUri],
      requireConsent: false,
      requiredAcr: null,
    };
    query = {
      client_id: 'app',
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid profile',
      prompt: 'none',
      state: 'state + & value',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
      nonce: 'nonce',
    };
    oauth = {
      validateAuthRequest: jest.fn().mockResolvedValue(client),
      checkTargets: jest.fn().mockResolvedValue({ resources: [] }),
      authorizeWithUser: jest
        .fn()
        .mockImplementation(async (_realm, _user, params) => {
          const uri = new URL(params.redirect_uri);
          uri.searchParams.set('code', 'test-code');
          uri.searchParams.set('state', params.state);
          return { redirectUrl: uri.toString() };
        }),
    };
    login = {
      sessionForAuthorization: jest.fn().mockResolvedValue({
        id: 'session-1',
        userId: user.id,
        user,
        createdAt: new Date(Date.now() - 60_000),
        satisfiedAcr: ACR_PASSWORD,
        amr: ['pwd'],
      }),
    };
    consent = {
      authorizationDeclines: jest.fn(),
      consentedScopes: jest.fn().mockResolvedValue(['openid', 'profile']),
      storeConsentRequest: jest.fn().mockResolvedValue('consent-1'),
    };
    stepUp = {
      getLoginSessionAcr: jest.fn().mockResolvedValue(ACR_PASSWORD),
      getRiskRequiredAcr: jest.fn().mockResolvedValue(null),
      satisfiesAcr: jest.fn((a, b) => strength(a) >= strength(b)),
      getAcrStrength: jest.fn(strength),
    };
    theme = { render: jest.fn() };
    req = { cookies: { IDENPLANE_SESSION: 'session-token' } };
    res = { status: jest.fn().mockReturnThis(), redirect: jest.fn() };
    // The flow runtime is off: every login resolves to the built-in one.
    const flowRuntime = {
      resolveBinding: jest.fn().mockResolvedValue({ kind: 'legacy' }),
    };
    startMfa = jest.fn();
    isMfaEnabled = jest.fn().mockResolvedValue(true);
    isMfaPolicyRequired = jest.fn().mockResolvedValue(false);
    controller = new OAuthController(
      oauth as never,
      login as never,
      consent as never,
      stepUp as never,
      theme as never,
      flowRuntime as never,
      {} as never, // requestObjects
      { startMfa } as never,
      { isMfaEnabled, isMfaPolicyRequired } as never,
      { hasCredentials: jest.fn().mockResolvedValue(false) } as never,
    );
  });

  async function authorize() {
    await controller.authorize(realm, query, req as never, res as never);
  }
  function redirect() {
    expect(res.redirect).toHaveBeenCalledTimes(1);
    expect(res.redirect.mock.calls[0][0]).toBe(302);
    return new URL(res.redirect.mock.calls[0][1], 'https://idp.example');
  }
  function expectSilentError(error: string) {
    const uri = redirect();
    expect(uri.origin + uri.pathname).toBe(
      'https://app.example/second-callback',
    );
    expect(uri.searchParams.get('tenant')).toBe('one');
    expect(uri.searchParams.get('error')).toBe(error);
    expect(uri.searchParams.get('state')).toBe(query.state);
    expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
    expect(consent.storeConsentRequest).not.toHaveBeenCalled();
    expect(theme.render).not.toHaveBeenCalled();
  }

  it('issues a code for an existing authenticated session and retains PKCE, nonce and session assurance', async () => {
    await authorize();
    expect(redirect().searchParams.get('code')).toBe('test-code');
    expect(oauth.authorizeWithUser).toHaveBeenCalledWith(realm, user, query, {
      authTime: expect.any(Date),
      acr: ACR_PASSWORD,
      amr: ['pwd'],
    });
    expect(theme.render).not.toHaveBeenCalled();
  });
  it.each(['missing', 'invalid'])(
    'returns login_required without a UI for a %s session',
    async (kind) => {
      if (kind === 'missing') req.cookies = {};
      else login.sessionForAuthorization.mockResolvedValue(null);
      await authorize();
      expectSilentError('login_required');
    },
  );
  it('returns consent_required without creating an interactive consent request', async () => {
    client.requireConsent = true;
    consent.consentedScopes.mockResolvedValue(null);
    await authorize();
    expectSilentError('consent_required');
  });
  it.each([true, false])(
    'honors a remembered decline with prompt=none and requireConsent=%s',
    async (required) => {
      client.requireConsent = required;
      consent.authorizationDeclines.mockResolvedValue({
        excluded: new Set(['profile', 'email']),
        required: new Set(['openid']),
      });
      oauth.checkTargets.mockResolvedValue({
        resources: [],
        scope: 'openid profile email',
      });
      consent.consentedScopes.mockResolvedValue(['openid']);
      await authorize();
      expect(redirect().searchParams.get('code')).toBe('test-code');
      expect(consent.storeConsentRequest).not.toHaveBeenCalled();
      expect(oauth.authorizeWithUser).toHaveBeenCalledWith(
        realm,
        user,
        query,
        expect.objectContaining({ approvedScopes: ['openid'] }),
      );
    },
  );
  it.each(['unrelated', 'matching', 'required', 'inactive', 'none'] as const)(
    'accepts new permissions without mandatory consent unless a required scope is blocked (%s)',
    async (kind) => {
      const db = createMockPrismaService();
      const service = new ConsentService(db as never, {} as never, {} as never);
      consent.authorizationDeclines.mockImplementation(
        service.authorizationDeclines.bind(service),
      );
      const refused = kind === 'unrelated' ? 'reports' : 'profile';
      if (kind !== 'none') {
        db.userConsentHistory.findMany.mockResolvedValue([
          {
            action: 'updated',
            metadata: {
              declinedCategories: { cat: { scopes: [refused], version: '1' } },
            },
          },
        ]);
      }
      db.consentCategory.findMany.mockResolvedValue(
        kind === 'inactive'
          ? []
          : [
              {
                id: 'cat',
                key: 'cat',
                scopes: [refused],
                configurableByUser: true,
              },
              ...(kind === 'required'
                ? [{ id: 'locked', key: 'profile', scopes: [], required: true }]
                : []),
            ],
      );
      query.scope = 'openid profile email';
      await authorize();
      expect(db.userConsentHistory.findMany).toHaveBeenCalledTimes(1);
      expect(db.userConsentHistory.findMany).toHaveBeenCalledWith({
        where: { userId: user.id, clientId: client.id },
        select: { action: true, metadata: true },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      expect(db.consentCategory.findMany).toHaveBeenCalledTimes(
        kind === 'none' ? 0 : 1,
      );
      expect(db.userConsent.findUnique).not.toHaveBeenCalled();
      expect(consent.consentedScopes).not.toHaveBeenCalled();
      if (kind === 'required') return expectSilentError('consent_required');
      expect(redirect().searchParams.get('code')).toBe('test-code');
      const context = oauth.authorizeWithUser.mock.calls[0][3];
      if (kind === 'inactive' || kind === 'none')
        expect(context.approvedScopes).toBeUndefined();
      else
        expect(context.approvedScopes).toEqual(
          kind === 'matching'
            ? ['openid', 'email']
            : ['openid', 'profile', 'email'],
        );
    },
  );

  it.each([false, true])(
    'allows a later default on a snapshot grant with prompt=none (category=%s)',
    async (categorized) => {
      client.requireConsent = true;
      const db = createMockPrismaService();
      const service = new ConsentService(db as never, {} as never, {} as never);
      consent.consentedScopes.mockImplementation(
        service.consentedScopes.bind(service),
      );
      db.userConsent.findUnique.mockResolvedValue({
        scopes: ['openid', 'profile'],
        updatedAt: new Date('2025-05-15'),
      });
      db.userConsentHistory.findMany.mockResolvedValue([
        {
          action: 'granted',
          metadata: {
            policyVersions: { profile: null },
            declinedCategories: {},
          },
        },
      ]);
      db.consentCategory.findMany.mockResolvedValue([
        {
          id: 'profile',
          key: 'profile',
          scopes: [],
          configurableByUser: true,
          policies: [],
        },
        ...(categorized
          ? [
              {
                id: 'new',
                key: 'new-default',
                scopes: [],
                configurableByUser: true,
                policies: [],
              },
            ]
          : []),
      ]);
      oauth.checkTargets.mockResolvedValue({
        resources: [],
        scope: 'openid profile new-default',
      });
      await authorize();
      expect(redirect().searchParams.get('code')).toBe('test-code');
      expect(oauth.authorizeWithUser.mock.calls[0][3].approvedScopes).toEqual([
        'openid',
        'profile',
        'new-default',
      ]);
      expect(db.userConsentHistory.findMany).toHaveBeenCalledTimes(1);
      expect(consent.authorizationDeclines).not.toHaveBeenCalled();
      res.redirect.mockClear();
      oauth.authorizeWithUser.mockClear();
      query.scope += ' new-default';
      await authorize();
      expectSilentError('consent_required');
    },
  );

  it('completes prompt=none after withdrawing one category from a 1.6.1 grant', async () => {
    client.requireConsent = true;
    query.scope = 'openid profile email';
    const db = createMockPrismaService();
    db.$transaction.mockImplementation(async (run) => run(db));
    const legacy = {
      id: 'legacy',
      scopes: query.scope.split(' '),
      updatedAt: new Date('2025-03-01'),
    };
    Object.assign(db.userConsent, {
      findFirst: jest.fn().mockResolvedValue(legacy),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    });
    db.consentCategory.findMany.mockResolvedValue(
      ['profile', 'email'].map((key) => ({
        id: key,
        key,
        displayName: key,
        configurableByUser: true,
        showInAccountPortal: true,
        scopes: [],
        policies: [],
      })),
    );
    const service = new ConsentService(db as never, {} as never, {} as never);
    await service.withdrawCategory(realm.id, user.id, client.id, 'profile', {});
    const latest = db.userConsentHistory.create.mock.calls[0][0].data;
    db.userConsentHistory.findMany.mockResolvedValue([latest]);
    db.userConsent.findUnique.mockResolvedValue({
      ...legacy,
      scopes: latest.scopes,
    });
    consent.consentedScopes.mockImplementation(
      service.consentedScopes.bind(service),
    );
    await authorize();
    expect(redirect().searchParams.get('code')).toBe('test-code');
    expect(oauth.authorizeWithUser).toHaveBeenCalledWith(
      realm,
      user,
      query,
      expect.objectContaining({ approvedScopes: ['openid', 'email'] }),
    );
    expect(consent.storeConsentRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid_target', true],
    ['access_denied', true],
    ['invalid_target', false],
    ['access_denied', false],
  ] as const)(
    'revisits consent before a saved refusal causes %s (silent=%s)',
    async (error, silent) => {
      if (!silent) delete query.prompt;
      if (error === 'invalid_target') query.resource = 'https://api.example';
      consent.authorizationDeclines.mockResolvedValue({
        excluded: new Set(['profile']),
        required: new Set(['openid']),
      });
      oauth.checkTargets
        .mockResolvedValueOnce({ scope: query.scope, resources: [] })
        .mockResolvedValueOnce({ error });
      await authorize();
      expect(oauth.checkTargets).toHaveBeenLastCalledWith(
        realm,
        client,
        query,
        ['openid'],
      );
      if (silent) expectSilentError('consent_required');
      else {
        expect(redirect().pathname).toBe('/realms/test/consent');
        expect(consent.storeConsentRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            scopes: ['openid', 'profile'],
            oauthParams: query,
          }),
        );
        expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
      }
    },
  );

  it.each([true, false])(
    'denies a fully declined request without an empty code (silent=%s)',
    async (silent) => {
      if (!silent) delete query.prompt;
      query.scope = 'profile';
      client.requireConsent = true;
      consent.consentedScopes.mockResolvedValue([]);
      await authorize();
      expectSilentError('access_denied');
    },
  );

  it('allows an explicitly empty scope list when consent removed nothing', async () => {
    client.requireConsent = true;
    query.scope = '';
    consent.consentedScopes.mockResolvedValue([]);
    await authorize();
    expect(redirect().searchParams.get('code')).toBe('test-code');
    expect(consent.storeConsentRequest).not.toHaveBeenCalled();
  });

  it('uses existing consent for the requested scopes', async () => {
    client.requireConsent = true;
    await authorize();
    expect(redirect().searchParams.get('code')).toBe('test-code');
    expect(consent.consentedScopes).toHaveBeenCalledWith(
      user.id,
      client.id,
      ['openid', 'profile'],
      realm.id,
      ['openid', 'profile'],
    );
  });
  it.each(['requested', 'client', 'risk', 'policy'])(
    'returns interaction_required for stronger %s assurance',
    async (source) => {
      if (source === 'requested') query.acr_values = ACR_MFA;
      if (source === 'client') client.requiredAcr = ACR_MFA;
      if (source === 'policy') isMfaPolicyRequired.mockResolvedValue(true);
      if (source === 'risk')
        stepUp.getRiskRequiredAcr.mockResolvedValue(ACR_MFA);
      await authorize();
      expectSilentError('interaction_required');
    },
  );
  it('does not bypass an assurance requirement when the session record is missing', async () => {
    login.sessionForAuthorization.mockResolvedValue(null);
    client.requiredAcr = ACR_MFA;
    await authorize();
    expectSilentError('login_required');
  });
  it('allows an existing session that already satisfies the requested assurance', async () => {
    client.requiredAcr = ACR_MFA;
    stepUp.getLoginSessionAcr.mockResolvedValue(ACR_MFA);
    await authorize();
    expect(isMfaPolicyRequired).not.toHaveBeenCalled();
    expect(redirect().searchParams.get('code')).toBe('test-code');
    expect(oauth.authorizeWithUser.mock.calls[0][3]).toEqual({
      authTime: expect.any(Date),
      acr: ACR_MFA,
      amr: ['pwd', 'otp'],
    });
  });
  it.each(['none login', 'none consent', 'none select_account'])(
    'rejects conflicting prompt values: %s',
    async (prompt) => {
      query.prompt = prompt;
      await authorize();
      expectSilentError('invalid_request');
      expect(login.sessionForAuthorization).not.toHaveBeenCalled();
    },
  );
  it('preserves an explicitly empty state in a silent error', async () => {
    req.cookies = {};
    query.state = '';
    await authorize();
    expectSilentError('login_required');
    expect(redirect().searchParams.has('state')).toBe(true);
  });
  it('retains normal SSO when no prompt is supplied', async () => {
    delete query.prompt;
    await authorize();
    expect(redirect().searchParams.get('code')).toBe('test-code');
  });
  it.each([{ prompt: 'login' }, { max_age: '0' }])(
    'requires a new first factor before policy MFA with %j',
    async (params) => {
      delete query.prompt;
      Object.assign(query, params);
      isMfaPolicyRequired.mockResolvedValue(true);
      await authorize();
      expect(redirect().pathname).toBe('/realms/test/login');
      expect(startMfa).not.toHaveBeenCalled();
      expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
    },
  );
  it.each(['select_account', 'select_account consent', 'login select_account'])(
    'shows the login page instead of reusing the session for prompt=%s',
    async (prompt) => {
      query.prompt = prompt;
      await authorize();
      expect(redirect().pathname).toBe('/realms/test/login');
      expect(redirect().searchParams.get('prompt')).toBe(prompt);
      expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
    },
  );
  it('honors explicit consent even when a previous consent exists', async () => {
    query.prompt = 'consent';
    await authorize();
    expect(redirect().pathname).toBe('/realms/test/consent');
    expect(consent.storeConsentRequest).toHaveBeenCalled();
    expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
  });
  it.each([
    { source: 'policy', enrolled: true },
    { source: 'policy', enrolled: false },
    { source: 'client', enrolled: true },
    { source: 'client', enrolled: false },
  ])(
    'steps up the existing session for $source MFA (enrolled=$enrolled)',
    async ({ source, enrolled }) => {
      delete query.prompt;
      if (source === 'policy') {
        isMfaPolicyRequired.mockResolvedValue(true);
      } else {
        client.requiredAcr = ACR_MFA;
        query.acr_values = ACR_WEBAUTHN;
      }
      isMfaEnabled.mockResolvedValue(enrolled);
      await authorize();
      if (source === 'policy')
        expect(isMfaPolicyRequired).toHaveBeenCalledWith(realm, user.id);
      expect(startMfa).toHaveBeenCalledWith(
        realm,
        user,
        query,
        { enrolled, primaryAmr: ['pwd'], stepUpSessionId: 'session-1' },
        res,
      );
      expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
    },
  );
  it.each(['none', ''])(
    'keeps voluntary MFA at password level without a factor (prompt=%s)',
    async (prompt) => {
      query.prompt = prompt;
      query.acr_values = ACR_MFA;
      isMfaEnabled.mockResolvedValue(false);
      await authorize();
      expect(redirect().searchParams.get('code')).toBe('test-code');
      expect(oauth.authorizeWithUser.mock.calls[0][3].acr).toBe(ACR_PASSWORD);
      expect(startMfa).not.toHaveBeenCalled();
    },
  );
  it('does not downgrade a risk requirement to a voluntary preference', async () => {
    delete query.prompt;
    stepUp.getRiskRequiredAcr.mockResolvedValue(ACR_MFA);
    isMfaEnabled.mockResolvedValue(false);
    await authorize();
    expect(startMfa).toHaveBeenCalledWith(
      realm,
      user,
      query,
      expect.objectContaining({ enrolled: false }),
      res,
    );
    expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
  });
  it('keeps the hosted request, including an empty state, for an enforced essential claim', async () => {
    const previous = process.env.ENFORCE_ACR_ON_FRESH_LOGIN;
    process.env.ENFORCE_ACR_ON_FRESH_LOGIN = 'true';
    try {
      delete query.prompt;
      query.state = '';
      query.claims = JSON.stringify({
        id_token: { acr: { essential: true, value: ACR_MFA } },
      });
      const expected = { ...query };
      query.unrelated = 'omit';
      isMfaEnabled.mockResolvedValue(false);
      await authorize();
      expect(startMfa).toHaveBeenCalledWith(
        realm,
        user,
        expected,
        expect.objectContaining({
          enrolled: false,
          stepUpSessionId: 'session-1',
        }),
        res,
      );
      expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.ENFORCE_ACR_ON_FRESH_LOGIN;
      else process.env.ENFORCE_ACR_ON_FRESH_LOGIN = previous;
    }
  });
  it('refuses a mandatory passkey when unavailable without handing the browser a JSON challenge', async () => {
    delete query.prompt;
    client.requiredAcr = ACR_WEBAUTHN;
    await authorize();
    expectSilentError('unmet_authentication_requirements');
  });
  it('does not redirect to an invalid redirect URI even in silent mode', async () => {
    oauth.validateAuthRequest.mockRejectedValue(
      new BadRequestException('Invalid redirect_uri'),
    );
    await authorize();
    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(theme.render).toHaveBeenCalled();
  });
});
