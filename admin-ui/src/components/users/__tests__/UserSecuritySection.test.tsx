import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { mockMe, SignedIn } from '../../../test/signedIn';
import { ADMIN_MFA_EVENT, STEP_UP_DONE_EVENT } from '../../../api/client';
import UserSecuritySection from '../UserSecuritySection';

const BASE = '/admin/realms';

describe('UserSecuritySection', () => {
  const section = (
    <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />
  );
  const root = BASE + '/my-realm';
  const status = root + '/users/u1/mfa/status';
  const locks = root + '/brute-force/locked-users';
  const lockedUntil = new Date(Date.now() + 600_000).toISOString();

  it('unlocks only the selected user, once, and refreshes the dashboard lock list', async () => {
    const pending = Promise.withResolvers<void>();
    const other = { id: 'u2', lockedUntil };
    const unlock = vi.fn(async () => {
      await pending.promise;
      return HttpResponse.json({});
    });
    server.use(
      http.get(status, () => HttpResponse.json({ enabled: false })),
      http.get(locks, () =>
        HttpResponse.json(
          unlock.mock.calls.length
            ? [other]
            : [other, { id: 'u1', lockedUntil }],
        ),
      ),
      http.post(root + '/brute-force/users/u1/unlock', unlock),
    );
    const { queryClient } = render(section);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Unlock user' }),
    );
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent(/enables the account/);
    expect(unlock).not.toHaveBeenCalled();
    try {
      const confirm = within(dialog).getByRole('button', { name: 'Confirm' });
      await user.dblClick(confirm);
      await waitFor(() => expect(unlock).toHaveBeenCalledOnce());
      expect(confirm).toHaveAttribute('aria-busy', 'true');
    } finally {
      pending.resolve();
    }
    expect(await screen.findByText('User unlocked.')).toBeInTheDocument();
    await screen.findByText('Account is not locked.');
    expect(
      screen.queryByRole('button', { name: 'Unlock user' }),
    ).not.toBeInTheDocument();
    expect(queryClient.getQueryData(['lockedUsers', 'my-realm'])).toEqual([
      other,
    ]);
  });

  it('asks for a fresh MFA proof before confirming when the signed-in proof is stale', async () => {
    mockMe({
      roles: ['super-admin'],
      mfa: {
        enrolled: true,
        verified: true,
        authTime: 1,
        amr: ['otp'],
        required: true,
      },
    });
    server.use(
      http.get(status, () =>
        HttpResponse.json({ enabled: true, methods: ['totp'] }),
      ),
    );
    const stepUp = vi.fn(() =>
      window.dispatchEvent(
        new CustomEvent(STEP_UP_DONE_EVENT, { detail: { ok: true } }),
      ),
    );
    window.addEventListener(ADMIN_MFA_EVENT, stepUp);
    try {
      render(<SignedIn>{section}</SignedIn>);
      await userEvent.click(
        await screen.findByRole('button', { name: /Remove authenticator/ }),
      );
      expect(stepUp).toHaveBeenCalledOnce();
      expect(await screen.findByRole('alertdialog')).toHaveTextContent(
        'recovery codes',
      );
    } finally {
      window.removeEventListener(ADMIN_MFA_EVENT, stepUp);
    }
  });

  it('retries a failed status and removes TOTP alone, leaving the other factor and reset action', async () => {
    const fullReset = vi.fn();
    let removed = false;
    server.use(
      http.get(status, () => new HttpResponse(null, { status: 500 }), {
        once: true,
      }),
      http.get(status, () =>
        HttpResponse.json({
          enabled: true,
          methods: removed ? ['sms'] : ['sms', 'totp'],
        }),
      ),
      http.delete(
        root + '/users/u1/mfa/totp',
        () => new HttpResponse(null, { status: 403 }),
        { once: true },
      ),
      http.delete(root + '/users/u1/mfa/totp', () => {
        removed = true;
        return new HttpResponse(null, { status: 204 });
      }),
      http.delete(root + '/users/u1/mfa', fullReset),
    );
    const user = userEvent.setup();
    render(section);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load MFA status.',
    );
    expect(screen.queryByText('Not configured')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await user.click(
      await screen.findByRole('button', { name: /Remove authenticator/ }),
    );
    const dialog = within(screen.getByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Confirm' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/admin role/i);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await user.click(dialog.getByRole('button', { name: 'Confirm' }));
    await screen.findByText('Authenticator app removed.');
    await waitFor(() =>
      expect(screen.queryByText('Authenticator app')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Text message')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset MFA' })).toBeEnabled();
    expect(fullReset).not.toHaveBeenCalled();
  });

  it('hides interactive unlock and MFA controls from API keys', async () => {
    mockMe({ roles: ['super-admin'], kind: 'api-key' });
    server.use(
      http.get(status, () =>
        HttpResponse.json({ enabled: true, methods: ['totp'] }),
      ),
      http.get(locks, () => HttpResponse.json([{ id: 'u1', lockedUntil }])),
    );
    render(<SignedIn>{section}</SignedIn>);
    await screen.findByText('Authenticator app');
    await screen.findByText(/Locked until/);
    await waitFor(() =>
      expect(
        screen.queryByRole('button', {
          name: /Remove authenticator|Unlock user|Reset MFA/,
        }),
      ).not.toBeInTheDocument(),
    );
  });

  it('sends a temporary password when the switch is enabled', async () => {
    let body: unknown;
    server.use(
      http.get(status, () => HttpResponse.json({ enabled: false })),
      http.put(
        `${BASE}/:name/users/:id/reset-password`,
        async ({ request }) => {
          body = await request.json();
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );
    const user = userEvent.setup();
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    const temporary = screen.getByRole('switch', { name: 'Temporary' });
    expect(temporary).not.toBeChecked();
    await user.type(screen.getByLabelText('New Password'), 'TestPassword123!');
    await user.click(temporary);
    await user.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(body).toBeUndefined();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByText('Password reset successfully.'),
    ).toBeInTheDocument();
    expect(body).toEqual({ password: 'TestPassword123!', temporary: true });
    expect(temporary).not.toBeChecked();
  });

  it('shows password policy feedback locally without announcing the submitted value', async () => {
    server.use(
      http.get(status, () => HttpResponse.json({ enabled: false })),
      http.put(root + '/users/u1/reset-password', () =>
        HttpResponse.json(
          { message: ['password must contain at least one digit'] },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(section);
    const password = screen.getByLabelText('New Password');
    await user.type(password, 'sample.value');
    await user.click(screen.getByRole('button', { name: 'Reset Password' }));
    const dialog = within(screen.getByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Confirm' }));
    expect(await dialog.findByText('Include a digit.')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(
      'sample.value',
    );
    expect(
      screen.queryByRole('button', { name: 'Dismiss' }),
    ).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(password).toHaveFocus();
    expect(password).toHaveAccessibleDescription('Include a digit.');
    expect(password).toHaveValue('sample.value');
  });

  it('lists the second factors and removes only the phone', async () => {
    let smsDeleted = false;
    let allDeleted = false;
    server.use(
      http.get(`${BASE}/:name/users/:id/mfa/status`, () =>
        HttpResponse.json({ enabled: true, methods: ['totp', 'sms'] }),
      ),
      http.delete(`${BASE}/:name/users/:id/mfa/sms`, () => {
        smsDeleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
      http.delete(`${BASE}/:name/users/:id/mfa`, () => {
        allDeleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    expect(await screen.findByText('Authenticator app')).toBeInTheDocument();
    expect(screen.getByText('Text message')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove phone' }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText('The phone number has been removed.'),
    ).toBeInTheDocument();
    expect(smsDeleted).toBe(true);
    expect(allDeleted).toBe(false);
  });

  it('offers no separate phone removal when SMS is the only factor', async () => {
    server.use(
      http.get(`${BASE}/:name/users/:id/mfa/status`, () =>
        HttpResponse.json({ enabled: true, methods: ['sms'] }),
      ),
    );
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    expect(await screen.findByText('Text message')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Remove phone' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reset MFA' }),
    ).toBeInTheDocument();
  });
  it('a full reset removes passkeys by default', async () => {
    let query: string | null = 'unset';
    server.use(
      http.get(`${BASE}/:name/users/:id/mfa/status`, () =>
        HttpResponse.json({ enabled: true, methods: ['totp'], passkeys: 1 }),
      ),
      http.get(`${BASE}/:name/users/:id/mfa/passkeys`, () =>
        HttpResponse.json([
          {
            id: 'pk1',
            friendlyName: 'YubiKey',
            deviceType: 'singleDevice',
            backedUp: false,
            transports: ['usb'],
            createdAt: '2026-11-01T00:00:00Z',
            lastUsedAt: null,
          },
        ]),
      ),
      http.delete(`${BASE}/:name/users/:id/mfa`, ({ request }) => {
        query = new URL(request.url).searchParams.get('keepPasskeys');
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    expect(await screen.findByText('YubiKey')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset MFA' }));
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText('MFA has been reset successfully.'),
    ).toBeInTheDocument();
    expect(query).toBeNull();
  });

  it('the admin can keep the passkeys', async () => {
    let query: string | null = null;
    server.use(
      http.get(`${BASE}/:name/users/:id/mfa/status`, () =>
        HttpResponse.json({ enabled: true, methods: ['totp'], passkeys: 2 }),
      ),
      http.get(`${BASE}/:name/users/:id/mfa/passkeys`, () =>
        HttpResponse.json([]),
      ),
      http.delete(`${BASE}/:name/users/:id/mfa`, ({ request }) => {
        query = new URL(request.url).searchParams.get('keepPasskeys');
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    await user.click(await screen.findByRole('button', { name: 'Reset MFA' }));
    await user.click(
      screen.getByRole('checkbox', { name: /Keep the user's 2 passkeys/ }),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText('MFA has been reset successfully.'),
    ).toBeInTheDocument();
    expect(query).toBe('true');
  });

  it('a passkey-only user can be reset, and single passkeys removed', async () => {
    let removed = '';
    server.use(
      http.get(`${BASE}/:name/users/:id/mfa/status`, () =>
        HttpResponse.json({ enabled: false, methods: [], passkeys: 1 }),
      ),
      http.get(`${BASE}/:name/users/:id/mfa/passkeys`, () =>
        HttpResponse.json([
          {
            id: 'pk1',
            friendlyName: 'Unknown laptop',
            deviceType: 'multiDevice',
            backedUp: true,
            transports: ['internal'],
            createdAt: '2026-11-01T00:00:00Z',
            lastUsedAt: '2026-11-02T00:00:00Z',
          },
        ]),
      ),
      http.delete(`${BASE}/:name/users/:id/mfa/passkeys/:pk`, ({ params }) => {
        removed = String(params['pk']);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    expect(await screen.findByText('Unknown laptop')).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reset MFA' }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Remove passkey Unknown laptop' }),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText(
        'The passkey has been removed and the user signed out everywhere.',
      ),
    ).toBeInTheDocument();
    expect(removed).toBe('pk1');
  });

  it('lists email codes and passkeys, and turns off only the email codes', async () => {
    let emailDeleted = false;
    let allDeleted = false;
    server.use(
      http.get(`${BASE}/:name/users/:id/mfa/status`, () =>
        HttpResponse.json({
          enabled: true,
          methods: ['email', 'webauthn'],
          passkeys: 1,
        }),
      ),
      http.get(`${BASE}/:name/users/:id/mfa/passkeys`, () =>
        HttpResponse.json([]),
      ),
      http.delete(`${BASE}/:name/users/:id/mfa/email`, () => {
        emailDeleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
      http.delete(`${BASE}/:name/users/:id/mfa`, () => {
        allDeleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    expect(await screen.findByText('Email codes')).toBeInTheDocument();
    expect(screen.getByText('Passkey / security key')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Turn off email codes' }),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText('Email codes have been turned off.'),
    ).toBeInTheDocument();
    expect(emailDeleted).toBe(true);
    expect(allDeleted).toBe(false);
  });

  it('offers no separate email-code removal when it is the only factor', async () => {
    server.use(
      http.get(`${BASE}/:name/users/:id/mfa/status`, () =>
        HttpResponse.json({ enabled: true, methods: ['email'] }),
      ),
    );
    render(
      <UserSecuritySection realmName="my-realm" userId="u1" username="alice" />,
    );

    expect(await screen.findByText('Email codes')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Turn off email codes' }),
    ).not.toBeInTheDocument();
  });
});
