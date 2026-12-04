import { BadRequestException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import type { Request } from 'express';
import { WebAuthnController } from './webauthn.controller.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { LoginEventType } from '../events/event-types.js';

/**
 * Removing a passkey where passkeys count as a second factor: a user who
 * must have MFA keeps at least one factor, and the removal is audited.
 */
describe('WebAuthnController passkey removal', () => {
  const realm = {
    id: 'realm-1',
    name: 'acme',
    webAuthnEnabled: true,
    webAuthnMfaEnabled: true,
  } as unknown as Realm;
  const req = {
    cookies: { [SESSION_COOKIE]: 'sso' },
    headers: {},
    socket: { remoteAddress: '203.0.113.9' },
  } as unknown as Request;

  let webAuthn: { removeCredential: jest.Mock; countCredentials: jest.Mock };
  let mfa: { isMfaPolicyRequired: jest.Mock; getEnrolledFactors: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let controller: WebAuthnController;

  beforeEach(() => {
    webAuthn = {
      removeCredential: jest.fn().mockResolvedValue(undefined),
      countCredentials: jest.fn().mockResolvedValue(1),
    };
    mfa = {
      isMfaPolicyRequired: jest.fn().mockResolvedValue(true),
      getEnrolledFactors: jest.fn().mockResolvedValue(['webauthn']),
    };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    controller = new WebAuthnController(
      webAuthn as never,
      {
        validateLoginSession: jest.fn().mockResolvedValue({ id: 'u-1' }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      mfa as never,
      events as never,
    );
  });

  it('keeps the last passkey of a user who must have a second factor', async () => {
    await expect(
      controller.removeCredential(realm, 'cred-1', req),
    ).rejects.toThrow(BadRequestException);
    expect(webAuthn.removeCredential).not.toHaveBeenCalled();
  });

  it('removes one of several passkeys, and records the removal', async () => {
    webAuthn.countCredentials.mockResolvedValue(2);
    await controller.removeCredential(realm, 'cred-1', req);
    expect(webAuthn.removeCredential).toHaveBeenCalledWith(
      'u-1',
      'realm-1',
      'cred-1',
    );
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        realmId: 'realm-1',
        type: LoginEventType.REMOVE_CREDENTIAL,
        userId: 'u-1',
        details: { credentialType: 'webauthn' },
      }),
    );
  });

  it('removes the last passkey while another factor is left', async () => {
    mfa.getEnrolledFactors.mockResolvedValue(['totp', 'webauthn']);
    await controller.removeCredential(realm, 'cred-1', req);
    expect(webAuthn.removeCredential).toHaveBeenCalled();
  });

  it('removes the last passkey where passkeys are not a second factor', async () => {
    await controller.removeCredential(
      { ...realm, webAuthnMfaEnabled: false } as Realm,
      'cred-1',
      req,
    );
    expect(webAuthn.removeCredential).toHaveBeenCalled();
    expect(mfa.isMfaPolicyRequired).not.toHaveBeenCalled();
  });
});
