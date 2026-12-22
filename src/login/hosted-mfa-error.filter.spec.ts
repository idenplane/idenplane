import {
  MFA_CHALLENGE_COOKIE,
  MFA_ENROLLMENT_COOKIE,
} from '../authn-core/cookies.js';
import { HostedCsrfException } from '../common/csrf/csrf.service.js';
import { HostedMfaErrorFilter } from './hosted-mfa-error.filter.js';

describe('HostedMfaErrorFilter', () => {
  const realm = { id: 'realm-1', name: 'acme' };
  const oauthParams = {
    client_id: 'app',
    redirect_uri: 'https://app.example/cb',
    response_type: 'code',
    response_mode: 'form_post',
    state: 'resume',
  };

  function setup(path: string) {
    const req = {
      realm,
      path,
      cookies: {
        [MFA_CHALLENGE_COOKIE]: 'challenge',
        [MFA_ENROLLMENT_COOKIE]: 'enrol',
      },
    };
    const res = {
      status: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    };
    const mfa = { getMfaChallenge: jest.fn(), getMfaEnrollment: jest.fn() };
    const oauth = {
      validateAuthRequest: jest.fn().mockResolvedValue({ id: 'client' }),
    };
    const theme = { render: jest.fn(), renderAuthorizationForm: jest.fn() };
    const filter = new HostedMfaErrorFilter(
      mfa as never,
      oauth as never,
      theme as never,
    );
    const fail = (error = new Error('unavailable')) =>
      filter.catch(error, host as never);
    return { res, mfa, oauth, theme, fail };
  }

  it('revalidates the matching challenge and preserves the requested response mode', async () => {
    const { res, mfa, oauth, theme, fail } = setup('/realms/acme/totp/email');
    mfa.getMfaChallenge.mockResolvedValue({ realmId: realm.id, oauthParams });
    await fail();
    expect(mfa.getMfaEnrollment).not.toHaveBeenCalled();
    expect(oauth.validateAuthRequest).toHaveBeenCalledWith(realm, oauthParams);
    expect(theme.renderAuthorizationForm).toHaveBeenCalledWith(res, realm, {
      url: oauthParams.redirect_uri,
      fields: { error: 'unmet_authentication_requirements', state: 'resume' },
    });
  });

  it('shows a local way back for a foreign enrolment', async () => {
    const { res, mfa, oauth, theme, fail } = setup(
      '/realms/acme/account/totp-setup',
    );
    mfa.getMfaEnrollment.mockResolvedValue({ realmId: 'other', oauthParams });
    await fail();
    expect(oauth.validateAuthRequest).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
    expect(theme.render).toHaveBeenCalledWith(
      res,
      realm,
      'login',
      'error',
      expect.objectContaining({ backUrl: '/realms/acme/login' }),
    );
  });

  it('keeps the hosted CSRF retry without discarding MFA', async () => {
    const { res, mfa, fail } = setup('/realms/acme/totp');
    await fail(
      new HostedCsrfException('/realms/acme/totp', 'csrf', '/realms/acme'),
    );
    expect(res.redirect).toHaveBeenCalledWith(303, '/realms/acme/totp');
    expect(mfa.getMfaChallenge).not.toHaveBeenCalled();
  });
});
