import type { Request } from 'express';
import type { Realm, User } from '@prisma/client';
import { PostAuthService } from './post-auth.service.js';
import {
  DEVICE_REQUEST_COOKIE,
  ORG_REAUTH_COOKIE,
  SAML_REQUEST_COOKIE,
} from '../authn-core/cookies.js';

describe('PostAuthService: a sign-in for no client', () => {
  const realm = { id: 'realm-1', name: 'demo' } as Realm;
  const user = { id: 'user-1' } as User;
  const service = new PostAuthService({} as any, {} as any);

  const after = (cookies: Record<string, string>) =>
    service.continueAuthorization(realm, user, null, {}, {}, {
      cookies,
    } as unknown as Request);

  it('lands on the account page when nothing waits', async () => {
    await expect(after({})).resolves.toBe('/realms/demo/account');
  });

  it('answers a waiting SAML request', async () => {
    await expect(after({ [SAML_REQUEST_COOKIE]: 'h' })).resolves.toBe(
      '/realms/demo/protocol/saml/resume',
    );
  });

  it('goes back to a waiting device verification', async () => {
    await expect(after({ [DEVICE_REQUEST_COOKIE]: 'h' })).resolves.toBe(
      '/realms/demo/device/continue',
    );
  });

  it('goes back to the organization admin page that asked for a new sign-in', async () => {
    const page = '/realms/demo/account/organizations/acme/sso';
    await expect(after({ [ORG_REAUTH_COOKIE]: page })).resolves.toBe(page);
  });

  it('ignores an organization return that is not a portal page of this realm', async () => {
    for (const bad of [
      'https://evil.example/realms/demo/account/organizations/x',
      '/realms/other/account/organizations/acme',
      '/realms/demo/account/organizations/../../admin',
      '/realms/demo/account/organizations//evil.example',
    ]) {
      await expect(after({ [ORG_REAUTH_COOKIE]: bad })).resolves.toBe(
        '/realms/demo/account',
      );
    }
  });
});
