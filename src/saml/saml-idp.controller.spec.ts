import type { Realm, SamlServiceProvider } from '@prisma/client';
import { SamlIdpController } from './saml-idp.controller.js';
import { NAMEID_FORMATS } from '../identity-providers/saml-config.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';

describe('SAML AuthnRequest policy', () => {
  const realm = { id: 'realm', name: 'realm' } as Realm;
  const sp = {
    id: 'sp',
    acsUrl: 'https://sp.example/acs',
    nameIdFormat: NAMEID_FORMATS.emailAddress,
  } as SamlServiceProvider;
  const request = {
    id: '_id',
    acsUrl: null,
    forceAuthn: false,
    isPassive: false,
    nameIdPolicy: null as string | null,
  };
  const req = { originalUrl: '/saml', cookies: {} };
  const res = {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    redirect: jest.fn(),
    set: jest.fn(),
    send: jest.fn(),
  };
  const issueSamlError = jest.fn().mockResolvedValue('error');
  const validateLoginSession = jest.fn();
  const issueSamlResponse = jest
    .fn()
    .mockResolvedValue({ samlResponse: 'signed' });
  const pending = jest.fn();

  const sso = (
    options: Partial<typeof request>,
    cookies = {},
    theme = 'idenplane',
    provider = sp,
  ) => {
    const controller = new SamlIdpController(
      {
        receiveAuthnRequest: jest.fn().mockResolvedValue({
          sp: provider,
          request: { ...request, ...options },
          relayState: 'relay',
        }),
        claimRequestId: jest.fn(),
        issueSamlError,
        issueSamlResponse,
      } as any,
      {} as any,
      {
        validateLoginSession,
        findLoginSession: jest
          .fn()
          .mockResolvedValue({ id: 'session-id', createdAt: new Date() }),
      } as any,
      { pendingAction: { create: pending } } as any,
      { generateSecret: jest.fn(), sha256: jest.fn() } as any,
      {
        resolveBinding: jest.fn().mockResolvedValue({ kind: 'legacy' }),
      } as any,
      {} as any,
      { record: jest.fn() } as any,
      { sessionIndexFor: jest.fn(), recordParticipant: jest.fn() } as any,
      {
        resolveAndRemember: () => ({ locale: 'en' }),
        isRtl: () => false,
      } as any,
      { getRealmThemeName: () => theme } as any,
      {
        getMessages: (name: string) =>
          name === 'idenplane'
            ? { pageTitleSignIn: 'Sign In', deviceContinue: 'Continue' }
            : {},
      } as any,
    );
    return controller.ssoRedirect(
      realm,
      { ...req, cookies } as any,
      res as any,
    );
  };

  beforeEach(() => {
    jest.clearAllMocks();
    validateLoginSession.mockReset();
  });

  it('sends a passive request without a session back to its ACS', async () => {
    await sso({ isPassive: true });
    expect(issueSamlError).toHaveBeenCalledWith(
      realm,
      sp,
      request.id,
      sp.acsUrl,
      'NoPassive',
    );
    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining(sp.acsUrl));
    expect(res.set).toHaveBeenCalledWith(
      'Content-Security-Policy',
      expect.stringContaining('form-action https://sp.example'),
    );
  });

  it('returns NoPassive when the request requires fresh and passive authentication', async () => {
    await sso(
      { isPassive: true, forceAuthn: true },
      { [SESSION_COOKIE]: 'session' },
    );
    expect(issueSamlError).toHaveBeenCalledWith(
      realm,
      sp,
      request.id,
      sp.acsUrl,
      'NoPassive',
    );
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('directs ForceAuthn to fresh sign-in even when a session cookie exists', async () => {
    await sso({ forceAuthn: true }, { [SESSION_COOKIE]: 'session' });
    expect(validateLoginSession).not.toHaveBeenCalled();
    expect(pending).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          data: expect.objectContaining({ freshAfter: expect.any(Number) }),
        }),
      }),
    );
    expect(res.redirect).toHaveBeenCalledWith(
      302,
      '/realms/realm/login?saml=1',
    );
  });

  it('rejects an unsupported NameID format', async () => {
    await sso({
      nameIdPolicy: 'urn:example:unknown-name-id',
    });
    expect(issueSamlError).toHaveBeenCalledWith(
      realm,
      sp,
      request.id,
      sp.acsUrl,
      'InvalidNameIDPolicy',
    );
    expect(res.redirect).not.toHaveBeenCalled();
  });
  it.each([
    [NAMEID_FORMATS.persistent, NAMEID_FORMATS.persistent],
    [NAMEID_FORMATS.transient, NAMEID_FORMATS.transient],
    [NAMEID_FORMATS.unspecified, undefined],
  ])(
    'negotiates %s with an email-configured service provider',
    async (requested, override) => {
      const user = { id: 'user-1', email: 'user@example.test' };
      validateLoginSession.mockResolvedValue(user);
      await sso({ nameIdPolicy: requested }, { [SESSION_COOKIE]: 'session' });
      expect(issueSamlResponse).toHaveBeenCalledWith(
        realm,
        sp,
        user,
        expect.objectContaining({ nameIdFormat: override }),
      );
      expect(issueSamlError).not.toHaveBeenCalled();
    },
  );

  it('rejects an explicit email requirement for an email-configured provider when the user has no email', async () => {
    validateLoginSession.mockResolvedValue({ id: 'user-1', email: null });
    await sso(
      { nameIdPolicy: NAMEID_FORMATS.emailAddress },
      { [SESSION_COOKIE]: 'session' },
    );
    expect(issueSamlError).toHaveBeenCalledWith(
      realm,
      sp,
      request.id,
      sp.acsUrl,
      'InvalidNameIDPolicy',
    );
  });

  it('allows the email format username fallback when the provider has another configured format', async () => {
    const user = { id: 'user-1', username: 'alice', email: null };
    const provider = { ...sp, nameIdFormat: NAMEID_FORMATS.persistent };
    validateLoginSession.mockResolvedValue(user);
    await sso(
      { nameIdPolicy: NAMEID_FORMATS.emailAddress },
      { [SESSION_COOKIE]: 'session' },
      'idenplane',
      provider,
    );
    expect(issueSamlResponse).toHaveBeenCalledWith(
      realm,
      provider,
      user,
      expect.objectContaining({ nameIdFormat: NAMEID_FORMATS.emailAddress }),
    );
  });

  it('uses the bundled messages when a standalone login theme omits SAML form labels', async () => {
    await sso({ isPassive: true }, {}, 'standalone');
    expect(res.send).toHaveBeenCalledWith(
      expect.stringContaining('<title>Sign In</title>'),
    );
    expect(res.send).toHaveBeenCalledWith(
      expect.stringContaining('>Continue</button>'),
    );
  });
});
