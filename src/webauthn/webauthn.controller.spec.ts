import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Realm, User } from '@prisma/client';
import type { Request, Response } from 'express';
import { WebAuthnController } from './webauthn.controller.js';
import { WEBAUTHN_LOGIN_COOKIE } from '../authn-core/cookies.js';

/**
 * The passkey sign-in outside a custom flow (the login page's button and
 * passkey autofill both post here) applies the brute-force lockouts the
 * password sign-in applies, with the same answers.
 */
describe('WebAuthnController passkey sign-in lockouts', () => {
  const realm = {
    id: 'realm-1',
    name: 'acme',
    bruteForceEnabled: true,
    requireEmailVerification: false,
  } as unknown as Realm;
  const alice = {
    id: 'u-alice',
    username: 'alice',
    enabled: true,
    lockedUntil: null,
  } as unknown as User;

  let webAuthn: { verifyAuthentication: jest.Mock };
  let login: {
    assertIpNotLocked: jest.Mock;
    assertAccountNotLocked: jest.Mock;
  };
  let flowRuntime: { dispatch: jest.Mock };
  let gates: { evaluate: jest.Mock };
  let loginFlow: { finishLogin: jest.Mock };
  let controller: WebAuthnController;

  const req = {
    cookies: { [WEBAUTHN_LOGIN_COOKIE]: 'binding-1' },
    headers: {},
    ip: '203.0.113.9',
    socket: { remoteAddress: '203.0.113.9' },
  } as unknown as Request;
  const response = () => {
    const res = {
      clearCookie: jest.fn(),
      json: jest.fn(),
    };
    return res as unknown as Response & {
      clearCookie: jest.Mock;
      json: jest.Mock;
    };
  };
  const body = { response: { id: 'cred-1' } } as never;

  beforeEach(() => {
    webAuthn = {
      verifyAuthentication: jest.fn(
        async (
          _realm: unknown,
          _response: unknown,
          _binding: unknown,
          assertAllowed?: (user: User) => void,
        ) => {
          assertAllowed?.(alice);
          return { user: alice };
        },
      ),
    };
    login = {
      assertIpNotLocked: jest.fn().mockResolvedValue(undefined),
      assertAccountNotLocked: jest.fn(),
    };
    flowRuntime = { dispatch: jest.fn().mockResolvedValue(false) };
    gates = { evaluate: jest.fn().mockResolvedValue({ kind: 'continue' }) };
    loginFlow = {
      finishLogin: jest.fn().mockResolvedValue('/realms/acme/account'),
    };
    controller = new WebAuthnController(
      webAuthn as never,
      login as never,
      {} as never,
      {} as never,
      flowRuntime as never,
      loginFlow as never,
      gates as never,
    );
  });

  it('signs in when neither the IP nor the account is locked', async () => {
    const res = response();
    await controller.completeAuthentication(realm, body, req, res);
    expect(login.assertIpNotLocked).toHaveBeenCalledWith(
      realm,
      expect.any(String),
    );
    expect(login.assertAccountNotLocked).toHaveBeenCalledWith(realm, alice);
    expect(loginFlow.finishLogin).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      redirectUrl: '/realms/acme/account',
    });
  });

  it('refuses a blocked IP with "Invalid credentials" before the assertion is looked at', async () => {
    login.assertIpNotLocked.mockRejectedValue(
      new UnauthorizedException('Invalid credentials'),
    );
    const res = response();
    await expect(
      controller.completeAuthentication(realm, body, req, res),
    ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));
    expect(webAuthn.verifyAuthentication).not.toHaveBeenCalled();
    expect(loginFlow.finishLogin).not.toHaveBeenCalled();
    // The challenge handle is spent all the same.
    expect(res.clearCookie).toHaveBeenCalledWith(WEBAUTHN_LOGIN_COOKIE, {
      path: '/realms/acme',
    });
  });

  it('refuses a brute-force-locked account with the password sign-in answer, and issues nothing', async () => {
    login.assertAccountNotLocked.mockImplementation(() => {
      throw new UnauthorizedException(
        'Account is temporarily locked. Please try again later.',
      );
    });
    const res = response();
    await expect(
      controller.completeAuthentication(realm, body, req, res),
    ).rejects.toThrow(
      new UnauthorizedException(
        'Account is temporarily locked. Please try again later.',
      ),
    );
    expect(gates.evaluate).not.toHaveBeenCalled();
    expect(loginFlow.finishLogin).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('still refuses a disabled account first, as before', async () => {
    webAuthn.verifyAuthentication.mockImplementation(
      async (
        _realm: unknown,
        _response: unknown,
        _binding: unknown,
        assertAllowed?: (user: User) => void,
      ) => {
        assertAllowed?.({ ...alice, enabled: false } as User);
        return { user: alice };
      },
    );
    await expect(
      controller.completeAuthentication(realm, body, req, response()),
    ).rejects.toThrow(ForbiddenException);
    expect(login.assertAccountNotLocked).not.toHaveBeenCalled();
  });

  it('leaves a request bound to a custom flow to the flow runtime', async () => {
    flowRuntime.dispatch.mockResolvedValue(true);
    await controller.completeAuthentication(realm, body, req, response());
    expect(login.assertIpNotLocked).not.toHaveBeenCalled();
    expect(webAuthn.verifyAuthentication).not.toHaveBeenCalled();
  });
});
