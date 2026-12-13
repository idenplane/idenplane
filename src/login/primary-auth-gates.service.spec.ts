import type { Realm, User } from '@prisma/client';
import {
  PrimaryAuthGatesService,
  PASSWORD_CHANGE_RESUME_TYPE,
} from './primary-auth-gates.service.js';

describe('PrimaryAuthGatesService hosted continuations', () => {
  const findUnique = jest.fn();
  const gates = new PrimaryAuthGatesService(
    {} as never,
    {} as never,
    { sha256: (value: string) => value } as never,
    { recordLoginEvent: jest.fn() } as never,
    { pendingAction: { findUnique } } as never,
  );
  const realm = {
    id: 'realm-id',
    name: 'acme',
    requireEmailVerification: true,
  } as Realm;
  const user = {
    id: 'user',
    email: 'user@example.com',
    emailVerified: false,
  } as User;
  const form = { client_id: 'app', state: 'state &' };
  const req = {
    ipAddress: '192.0.2.1',
    userAgent: null,
    deviceFingerprint: null,
    form,
  };

  it('sends an unverified sign-in to the resend form with OAuth context', async () => {
    const result = await gates.evaluate(realm, user, req);
    expect(result.kind).toBe('block');
    if (result.kind !== 'block')
      throw new Error('the account should be blocked');
    const url = new URL(result.redirectUrl, 'https://idp.example.com');
    expect(url.pathname).toBe('/realms/acme/verify-email');
    expect(url.searchParams.get('required')).toBe('1');
    expect(url.searchParams.get('state')).toBe(form.state);
  });

  it('reads expired password change context in the same realm for a restart', async () => {
    findUnique.mockResolvedValue({
      type: PASSWORD_CHANGE_RESUME_TYPE,
      expiresAt: new Date(Date.now() - 1),
      data: { realmId: realm.id, oauthParams: form },
    });
    await expect(
      gates.passwordChangeRestartParams('token', realm.id),
    ).resolves.toEqual(form);
    await expect(
      gates.passwordChangeRestartParams('token', 'other-realm'),
    ).resolves.toEqual({});
  });
});
