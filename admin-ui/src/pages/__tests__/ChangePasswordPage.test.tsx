import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router';
import { act, render, screen, waitFor } from '../../test/utils';
import { server } from '../../test/mocks/server';
import { mockMe, SignedIn } from '../../test/signedIn';
import { clearCredentials, setCredentials } from '../../api/client';
import { setLanguage } from '../../i18n';
import { resetI18nForTests } from '../../i18n/core';
import StepUpPrompt from '../../components/StepUpPrompt';
import ChangePasswordPage from '../ChangePasswordPage';

const path = '/admin/auth/change-password';
const current = ' Current sample ';
const next = ' New sample ';

async function submit(confirmation = next) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Current password'), current);
  await user.type(screen.getByLabelText('New password'), next);
  await user.type(screen.getByLabelText('Confirm new password'), confirmation);
  await user.click(screen.getByRole('button', { name: 'Change password' }));
  return user;
}

afterEach(() => {
  clearCredentials();
  resetI18nForTests();
});

describe('ChangePasswordPage', () => {
  it('checks confirmation locally without sending passwords', async () => {
    const sent = vi.fn();
    server.use(
      http.post(path, () => {
        sent();
        return HttpResponse.error();
      }),
    );
    render(<ChangePasswordPage />);
    expect(screen.getByLabelText('Current password')).toHaveAttribute(
      'autocomplete',
      'current-password',
    );
    expect(screen.getByLabelText('New password')).toHaveAttribute(
      'type',
      'password',
    );
    expect(screen.getByLabelText('Confirm new password')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    await submit('mismatch');
    expect(screen.getByText(/new passwords don’t match/)).toBeInTheDocument();
    expect(sent).not.toHaveBeenCalled();
  });

  it('disables submission while pending, keeps the new bearer and clears the fields', async () => {
    const pending = Promise.withResolvers<void>();
    let body: unknown;
    let bearer: string | null = null;
    server.use(
      http.post(path, async ({ request }) => {
        body = await request.json();
        await pending.promise;
        return HttpResponse.json({ access_token: 'rotated' });
      }),
      http.get('/admin/auth/me', ({ request }) => {
        bearer = request.headers.get('authorization');
        return HttpResponse.json({
          kind: 'user',
          roles: ['view-only'],
          managedRealms: [],
        });
      }),
    );
    render(<ChangePasswordPage />);
    await submit();
    expect(
      screen.getByRole('button', { name: 'Changing password…' }),
    ).toBeDisabled();
    expect(screen.getByLabelText('Current password')).toBeDisabled();
    pending.resolve();
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Password changed',
    );
    expect(body).toEqual({ currentPassword: current, newPassword: next });
    await vi.waitFor(() => expect(bearer).toBe('Bearer rotated'));
    for (const input of screen.getAllByLabelText(/password/i))
      expect(input).toHaveValue('');
  });

  it.each([
    [
      'incorrect_current_password',
      'Current password',
      /current password is incorrect/,
    ],
    ['password_reused', 'New password', /haven’t used recently/],
    [
      'password_policy',
      'New password',
      /at least 16 characters.*uppercase letter.*digit/,
    ],
  ] as const)(
    'shows %s on the affected field',
    async (code, label, message) => {
      server.use(
        http.post(path, () =>
          HttpResponse.json(
            {
              code,
              minLength: 16,
              violations: ['minLength', 'uppercase', 'digit'],
            },
            { status: 400 },
          ),
        ),
      );
      render(<ChangePasswordPage />);
      await submit();
      expect(await screen.findByText(message)).toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText(label)).toHaveFocus());
      expect(screen.getByLabelText(label)).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(screen.getByLabelText(label)).toHaveAttribute(
        'aria-description',
        expect.stringMatching(message),
      );
      expect(
        screen.getByRole('button', { name: 'Change password' }),
      ).toBeEnabled();
    },
  );

  it('associates validation details without echoing rejected passwords', async () => {
    server.use(
      http.post(path, () =>
        HttpResponse.json(
          {
            message: current,
            fieldErrors: { newPassword: ['must contain at least one digit'] },
          },
          { status: 400 },
        ),
      ),
    );
    render(<ChangePasswordPage />);
    await submit();
    const input = screen.getByLabelText('New password');
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveAccessibleDescription('Include a digit.');
    expect(screen.queryByText(current.trim())).toBeNull();
  });

  it('shows the breach refusal in Arabic', async () => {
    await setLanguage('ar');
    server.use(
      http.post(path, () =>
        HttpResponse.json(
          {
            code: 'password_policy',
            violations: ['breached'],
          },
          { status: 400 },
        ),
      ),
    );
    render(<ChangePasswordPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('كلمة المرور الحالية'), current);
    await user.type(screen.getByLabelText('كلمة المرور الجديدة'), next);
    await user.type(screen.getByLabelText('تأكيد كلمة المرور الجديدة'), next);
    await user.click(screen.getByRole('button', { name: 'تغيير كلمة المرور' }));
    expect(await screen.findByText(/تسريب بيانات/)).toBeInTheDocument();
    await act(() => setLanguage('en'));
    expect(screen.getByText(/appeared in a data breach/)).toBeInTheDocument();
  });

  it.each([
    [429, 'Too many attempts'],
    [409, 'Your account changed'],
    [500, 'Couldn’t confirm'],
  ] as const)('shows a safe message for HTTP %i', async (status, text) => {
    server.use(
      http.post(path, () =>
        HttpResponse.json({ message: current }, { status }),
      ),
    );
    render(<ChangePasswordPage />);
    await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('alert')).not.toHaveTextContent('Current sample');
  });

  it('retries once with the verified session after the existing step-up prompt', async () => {
    const requests: (string | null)[] = [];
    setCredentials({ token: 'signed-in' });
    mockMe({});
    server.use(
      http.post(path, ({ request }) => {
        requests.push(request.headers.get('authorization'));
        return requests.length === 1
          ? HttpResponse.json(
              { code: 'admin_recent_mfa_required' },
              { status: 403 },
            )
          : HttpResponse.json({ access_token: 'rotated' });
      }),
      http.get('/admin/auth/mfa', () =>
        HttpResponse.json({
          totp: true,
          passkeys: [],
          recoveryCodes: { remaining: 0 },
        }),
      ),
      http.post('/admin/auth/step-up', () =>
        HttpResponse.json({ access_token: 'verified' }),
      ),
    );
    render(
      <>
        <StepUpPrompt />
        <ChangePasswordPage />
      </>,
    );
    const user = await submit();
    await user.type(
      await screen.findByLabelText('Authenticator code'),
      '123456',
    );
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Password changed',
    );
    expect(requests).toEqual(['Bearer signed-in', 'Bearer verified']);
  });

  it('does not retry a cancelled step-up and lets the admin try again', async () => {
    const sent = vi.fn();
    server.use(
      http.post(path, () => {
        sent();
        return HttpResponse.json(
          { code: 'admin_mfa_step_up_required' },
          { status: 403 },
        );
      }),
      http.get('/admin/auth/mfa', () =>
        HttpResponse.json({
          totp: true,
          passkeys: [],
          recoveryCodes: { remaining: 0 },
        }),
      ),
    );
    render(
      <>
        <StepUpPrompt />
        <ChangePasswordPage />
      </>,
    );
    const user = await submit();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Change password' }),
      ).toBeEnabled(),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('does not show the form to a signed-in API key on a direct visit', async () => {
    mockMe({ kind: 'api-key', username: null });
    render(
      <SignedIn>
        <Routes>
          <Route
            path="/console/change-password"
            element={<ChangePasswordPage />}
          />
          <Route path="/console" element={<p>Dashboard</p>} />
        </Routes>
      </SignedIn>,
      { initialUrl: '/console/change-password' },
    );
    expect(await screen.findByText('Dashboard')).toBeInTheDocument();
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
  });
});
