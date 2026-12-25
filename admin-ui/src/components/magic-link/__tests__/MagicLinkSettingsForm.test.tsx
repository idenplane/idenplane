import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import MagicLinkSettingsForm from '../MagicLinkSettingsForm';

describe('MagicLinkSettingsForm', () => {
  it('guards duplicate saves and keeps rejected settings beside the form', async () => {
    const pending = Promise.withResolvers<void>();
    let calls = 0;
    server.use(
      http.put('/admin/realms/:name', async () => {
        calls++;
        await pending.promise;
        return HttpResponse.json(
          {
            message: 'Setting rejected',
            fieldErrors: { magicLinkEmailSubject: ['is required'] },
          },
          { status: 400 },
        );
      }),
    );
    render(
      <MagicLinkSettingsForm
        realm={makeRealm({
          magicLinkEnabled: true,
          magicLinkEmailSubject: 'Sign in',
        })}
      />,
    );
    const save = screen.getByRole('button', { name: 'Save Changes' });
    const form = save.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'));
    pending.resolve();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Setting rejected',
    );
    const field = screen.getByDisplayValue('Sign in');
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription('This field is required');
    expect(calls).toBe(1);
  });

  it('seeds fields from the realm prop on first render (regression: was showing hardcoded defaults)', () => {
    render(
      <MagicLinkSettingsForm
        realm={makeRealm({
          magicLinkEnabled: true,
          magicLinkExpirySeconds: 600,
          magicLinkRateLimitPerEmail: 7,
          magicLinkRateLimitWindowSeconds: 1800,
          magicLinkEmailSubject: 'Your custom sign-in link',
        })}
      />,
    );

    expect(
      screen.getByLabelText(/enable magic link authentication/i),
    ).toBeChecked();
    expect(screen.getByDisplayValue('600')).toBeInTheDocument();
    expect(screen.getByDisplayValue('7')).toBeInTheDocument();
    expect(screen.getByDisplayValue('1800')).toBeInTheDocument();
    expect(
      screen.getByDisplayValue('Your custom sign-in link'),
    ).toBeInTheDocument();
  });

  it('submits only the magic-link fields and shows a success banner', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(
      <MagicLinkSettingsForm
        realm={makeRealm({
          name: 'my-realm',
          magicLinkEnabled: true,
          magicLinkExpirySeconds: 600,
          magicLinkRateLimitPerEmail: 7,
          magicLinkRateLimitWindowSeconds: 1800,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(
      await screen.findByText('Magic link settings updated successfully.'),
    ).toBeInTheDocument();
    expect(capturedBody).toEqual({
      magicLinkEnabled: true,
      magicLinkExpirySeconds: 600,
      magicLinkRateLimitPerEmail: 7,
      magicLinkRateLimitWindowSeconds: 1800,
      magicLinkEmailSubject: null,
      magicLinkEmailTemplate: null,
      emailOtpLoginEnabled: false,
    });
  });

  it('turns on sign-in with an emailed code', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(
      <MagicLinkSettingsForm
        realm={makeRealm({ name: 'my-realm', emailOtpLoginEnabled: false })}
      />,
    );

    const toggle = screen.getByLabelText(
      /enable sign-in with an emailed code/i,
    );
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(
      await screen.findByText('Magic link settings updated successfully.'),
    ).toBeInTheDocument();
    expect(capturedBody).toMatchObject({ emailOtpLoginEnabled: true });
  });
});
