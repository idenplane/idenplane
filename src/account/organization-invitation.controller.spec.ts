import { CsrfService } from '../common/csrf/csrf.service.js';
import { ForbiddenException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import {
  OrganizationInvitationController,
  ORG_INVITATION_COOKIE,
} from './organization-invitation.controller.js';

describe('OrganizationInvitationController', () => {
  const realm = { id: 'realm-1', name: 'acme' } as Realm;
  const user = {
    id: 'user-1',
    email: 'alice@example.test',
    emailVerified: true,
  };
  const organization = {
    id: 'org-1',
    name: 'Acme',
    displayName: 'Acme Inc.',
  };
  const invitation = { id: 'inv-1', role: 'admin' };

  let loginService: { validateLoginSession: jest.Mock };
  let organizations: {
    checkInvitation: jest.Mock;
    acceptInvitationAsUser: jest.Mock;
  };
  let themeRender: { render: jest.Mock };
  let csrf: {
    formToken: CsrfService['formToken'];
    refreshFormToken: CsrfService['refreshFormToken'];
    isToken: (value: unknown) => boolean;
    assertValid: CsrfService['assertValid'];
    generateToken: jest.Mock;
    cookieName: jest.Mock;
    validate: jest.Mock;
  };
  let controller: OrganizationInvitationController;

  const res = () => ({
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    redirect: jest.fn(),
  });
  const req = (
    cookies: Record<string, string> = {},
    query: Record<string, string> = {},
  ) => ({ cookies, query }) as any;
  const rendered = () => themeRender.render.mock.calls[0][4];

  beforeEach(() => {
    loginService = { validateLoginSession: jest.fn().mockResolvedValue(user) };
    organizations = {
      checkInvitation: jest.fn(),
      acceptInvitationAsUser: jest.fn(),
    };
    themeRender = { render: jest.fn() };
    csrf = {
      formToken: CsrfService.prototype.formToken,
      refreshFormToken: CsrfService.prototype.refreshFormToken,
      isToken: () => false,
      assertValid: CsrfService.prototype.assertValid,
      generateToken: jest.fn().mockReturnValue('csrf-1'),
      cookieName: jest.fn().mockReturnValue('IDENPLANE_CSRF_acme'),
      validate: jest.fn().mockReturnValue(true),
    };
    controller = new OrganizationInvitationController(
      loginService as any,
      organizations as any,
      themeRender as any,
      csrf as any,
    );
  });

  it('keeps the token from the link in a cookie and drops it from the URL', async () => {
    const r = res();
    await controller.show(realm, req({}, { token: 'tok' }), r as any);
    expect(r.cookie).toHaveBeenCalledWith(
      ORG_INVITATION_COOKIE,
      'tok',
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/realms/acme',
      }),
    );
    expect(r.redirect).toHaveBeenCalledWith(
      302,
      '/realms/acme/account/organization-invitation',
    );
    expect(organizations.checkInvitation).not.toHaveBeenCalled();
  });

  it('sends a visitor without a session to sign in, keeping the cookie', async () => {
    loginService.validateLoginSession.mockResolvedValue(null);
    const r = res();
    await controller.show(
      realm,
      req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
      r as any,
    );
    expect(r.redirect).toHaveBeenCalledWith(302, '/realms/acme/login');
    expect(r.clearCookie).not.toHaveBeenCalled();
  });

  it('shows a pending invitation with a CSRF-protected form', async () => {
    organizations.checkInvitation.mockResolvedValue({
      status: 'pending',
      invitation,
      organization,
    });
    const r = res();
    await controller.show(
      realm,
      req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
      r as any,
    );
    expect(organizations.checkInvitation).toHaveBeenCalledWith(
      realm,
      'tok',
      user,
    );
    expect(themeRender.render.mock.calls[0][3]).toBe('organization-invitation');
    expect(rendered()).toMatchObject({
      isPending: true,
      organizationName: 'Acme Inc.',
      role: 'admin',
      csrfToken: 'csrf-1',
    });
    expect(r.clearCookie).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid', 'isInvalid'],
    ['accepted', 'isUsed'],
    ['expired', 'isExpired'],
    ['wrong-email', 'isWrongEmail'],
    ['unverified-email', 'isUnverifiedEmail'],
  ])(
    'shows why a %s invitation cannot be accepted, and forgets it',
    async (status, flag) => {
      organizations.checkInvitation.mockResolvedValue({ status });
      const r = res();
      await controller.show(
        realm,
        req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
        r as any,
      );
      expect(rendered()).toMatchObject({ [flag]: true });
      expect(rendered()).not.toHaveProperty('csrfToken');
      expect(r.clearCookie).toHaveBeenCalledWith(
        ORG_INVITATION_COOKIE,
        expect.objectContaining({ path: '/realms/acme' }),
      );
    },
  );

  it('shows an invalid link without a remembered token', async () => {
    const r = res();
    await controller.show(realm, req({ IDENPLANE_SESSION: 's' }), r as any);
    expect(rendered()).toMatchObject({ isInvalid: true });
    expect(loginService.validateLoginSession).not.toHaveBeenCalled();
  });

  it('refuses a response without a valid CSRF token', async () => {
    csrf.validate.mockReturnValue(false);
    await expect(
      controller.respond(
        realm,
        { action: 'accept' },
        req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
        res() as any,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(organizations.acceptInvitationAsUser).not.toHaveBeenCalled();
  });

  it('accepts for the signed-in user and shows the organization joined', async () => {
    organizations.acceptInvitationAsUser.mockResolvedValue({
      status: 'pending',
      invitation,
      organization,
    });
    const r = res();
    await controller.respond(
      realm,
      { action: 'accept', _csrf: 'csrf-1' },
      req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
      r as any,
    );
    expect(organizations.acceptInvitationAsUser).toHaveBeenCalledWith(
      realm,
      'tok',
      user,
    );
    expect(rendered()).toMatchObject({
      isJoined: true,
      organizationName: 'Acme Inc.',
    });
    expect(r.clearCookie).toHaveBeenCalled();
  });

  it('shows why an accept was refused', async () => {
    organizations.acceptInvitationAsUser.mockResolvedValue({
      status: 'expired',
    });
    const r = res();
    await controller.respond(
      realm,
      { action: 'accept', _csrf: 'csrf-1' },
      req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
      r as any,
    );
    expect(rendered()).toMatchObject({ isExpired: true });
  });

  it('declining only forgets the link', async () => {
    const r = res();
    await controller.respond(
      realm,
      { action: 'decline', _csrf: 'csrf-1' },
      req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
      r as any,
    );
    expect(organizations.acceptInvitationAsUser).not.toHaveBeenCalled();
    expect(rendered()).toMatchObject({ isDeclined: true });
    expect(r.clearCookie).toHaveBeenCalled();
  });

  it('sends a response without a session to sign in', async () => {
    loginService.validateLoginSession.mockResolvedValue(null);
    const r = res();
    await controller.respond(
      realm,
      { action: 'accept', _csrf: 'csrf-1' },
      req({ [ORG_INVITATION_COOKIE]: 'tok', IDENPLANE_SESSION: 's' }),
      r as any,
    );
    expect(r.redirect).toHaveBeenCalledWith(302, '/realms/acme/login');
    expect(organizations.acceptInvitationAsUser).not.toHaveBeenCalled();
  });
});
