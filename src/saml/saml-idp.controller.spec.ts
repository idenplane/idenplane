import type { Realm, SamlServiceProvider } from '@prisma/client';
import { SamlIdpController } from './saml-idp.controller.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';

describe('SAML AuthnRequest policy', () => {
  const realm = { id: 'realm', name: 'realm' } as Realm;
  const sp = {
    id: 'sp',
    acsUrl: 'https://sp.example/acs',
    nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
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
  const pending = jest.fn();

  const sso = (options: Partial<typeof request>, cookies = {}) => {
    const controller = new SamlIdpController(
      {
        receiveAuthnRequest: jest
          .fn()
          .mockResolvedValue({
            sp,
            request: { ...request, ...options },
            relayState: 'relay',
          }),
        claimRequestId: jest.fn(),
        issueSamlError,
      } as any,
      {} as any,
      { validateLoginSession } as any,
      { pendingAction: { create: pending } } as any,
      { generateSecret: jest.fn(), sha256: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        resolveAndRemember: () => ({ locale: 'en' }),
        isRtl: () => false,
      } as any,
      { getRealmThemeName: () => 'idenplane' } as any,
      {
        getMessages: () => ({
          pageTitleSignIn: 'Sign In',
          deviceContinue: 'Continue',
        }),
      } as any,
    );
    return controller.ssoRedirect(
      realm,
      { ...req, cookies } as any,
      res as any,
    );
  };

  beforeEach(() => jest.clearAllMocks());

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

  it('rejects a requested NameID format the SP is not configured to receive', async () => {
    await sso({
      nameIdPolicy: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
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
});
