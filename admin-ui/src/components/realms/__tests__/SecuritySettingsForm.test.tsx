import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import SecuritySettingsForm from '../SecuritySettingsForm';

describe('SecuritySettingsForm', () => {
  it('seeds fields from the realm prop', () => {
    render(
      <SecuritySettingsForm
        realm={makeRealm({
          passwordMinLength: 12,
          maxLoginFailures: 7,
          riskThresholdStepUp: 40,
          riskThresholdBlock: 90,
        })}
      />,
    );
    expect(screen.getByDisplayValue('12')).toBeInTheDocument();
    expect(screen.getByDisplayValue('7')).toBeInTheDocument();
    expect(screen.getByDisplayValue('40')).toBeInTheDocument();
    expect(screen.getByDisplayValue('90')).toBeInTheDocument();
  });

  it('warns when brute-force protection is off', () => {
    render(<SecuritySettingsForm realm={makeRealm({ bruteForceEnabled: false })} />);
    expect(screen.getByTestId('brute-force-off-warning')).toHaveTextContent(
      'Brute-force protection is off',
    );
  });

  it('shows no brute-force warning when protection is on', () => {
    render(<SecuritySettingsForm realm={makeRealm({ bruteForceEnabled: true, permanentLockoutAfter: 0 })} />);
    expect(screen.queryByTestId('brute-force-off-warning')).not.toBeInTheDocument();
    expect(screen.queryByTestId('permanent-lockout-warning')).not.toBeInTheDocument();
  });

  it('shows the warning as soon as protection is switched off', async () => {
    const user = userEvent.setup();
    render(<SecuritySettingsForm realm={makeRealm({ bruteForceEnabled: true })} />);
    await user.click(screen.getByLabelText('Enable brute force protection'));
    expect(screen.getByTestId('brute-force-off-warning')).toBeInTheDocument();
  });

  it('warns that permanent lockout can be used to disable accounts', () => {
    render(<SecuritySettingsForm realm={makeRealm({ bruteForceEnabled: true, permanentLockoutAfter: 3 })} />);
    expect(screen.getByTestId('permanent-lockout-warning')).toBeInTheDocument();
  });

  it('hides WebAuthn, rate-limit, and impersonation fields when their toggles are off', () => {
    render(
      <SecuritySettingsForm
        realm={makeRealm({ webAuthnEnabled: false, rateLimitEnabled: false, impersonationEnabled: false })}
      />,
    );
    expect(screen.queryByLabelText('Relying Party Name')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Client req/min')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Max impersonation duration (seconds)')).not.toBeInTheDocument();
  });

  it('shows WebAuthn, rate-limit, and impersonation fields when their toggles are on', () => {
    render(
      <SecuritySettingsForm
        realm={makeRealm({
          webAuthnEnabled: true,
          webAuthnRpName: 'My App',
          webAuthnRpId: 'example.com',
          rateLimitEnabled: true,
          impersonationEnabled: true,
          impersonationMaxDuration: 900,
        })}
      />,
    );
    expect(screen.getByDisplayValue('My App')).toBeInTheDocument();
    expect(screen.getByDisplayValue('example.com')).toBeInTheDocument();
    expect(screen.getByText('Client req/min')).toBeInTheDocument();
    expect(screen.getByDisplayValue('900')).toBeInTheDocument();
  });

  it('shows the breach count only while the breached-password check is on', async () => {
    const user = userEvent.setup();
    render(<SecuritySettingsForm realm={makeRealm({ passwordBreachCheck: false })} />);
    expect(screen.queryByLabelText('Minimum breach count')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Refuse breached passwords'));
    expect(screen.getByLabelText('Minimum breach count')).toHaveValue(1);
  });

  it('shows the per-IP lockout settings while brute-force protection and the IP lockout are on', () => {
    const { unmount } = render(
      <SecuritySettingsForm
        realm={makeRealm({
          bruteForceEnabled: true,
          ipLockoutEnabled: true,
          ipLockoutMaxFailures: 40,
          ipLockoutWindow: 1200,
          ipLockoutDuration: 600,
        })}
      />,
    );
    expect(screen.getByLabelText('Failures per IP')).toHaveValue(40);
    expect(screen.getByLabelText('Within (seconds)')).toHaveValue(1200);
    expect(screen.getByLabelText('Block for (seconds)')).toHaveValue(600);
    unmount();

    render(<SecuritySettingsForm realm={makeRealm({ bruteForceEnabled: true, ipLockoutEnabled: false })} />);
    expect(screen.getByLabelText('Block an IP address after repeated failures')).not.toBeChecked();
    expect(screen.queryByLabelText('Failures per IP')).not.toBeInTheDocument();
  });

  it('submits the breached-password and per-IP lockout settings', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(<SecuritySettingsForm realm={makeRealm({ name: 'my-realm', bruteForceEnabled: true })} />);

    await user.click(screen.getByLabelText('Refuse breached passwords'));
    const minCount = screen.getByLabelText('Minimum breach count');
    await user.clear(minCount);
    await user.type(minCount, '5');
    const failures = screen.getByLabelText('Failures per IP');
    await user.clear(failures);
    await user.type(failures, '30');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Security settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toMatchObject({
      passwordBreachCheck: true,
      passwordBreachMinCount: 5,
      ipLockoutEnabled: true,
      ipLockoutMaxFailures: 30,
      ipLockoutWindow: 900,
      ipLockoutDuration: 900,
    });
  });

  it('submits the full security form and shows a success banner', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(<SecuritySettingsForm realm={makeRealm({ name: 'my-realm' })} />);

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Security settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).not.toBeNull();
    expect(capturedBody).toMatchObject({
      passwordMinLength: 8,
      bruteForceEnabled: false,
      mfaRequired: false,
      webAuthnEnabled: false,
      rateLimitEnabled: false,
      impersonationEnabled: false,
    });
  });

  it('submits the email-code and passkey second-factor settings', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(
      <SecuritySettingsForm
        realm={makeRealm({ name: 'my-realm', webAuthnEnabled: true, webAuthnMfaEnabled: true })}
      />,
    );

    const email = screen.getByLabelText('Offer email codes as a second factor');
    expect(email).not.toBeChecked();
    await user.click(email);
    const passkeys = screen.getByLabelText('Use passkeys and security keys as a second factor');
    expect(passkeys).toBeChecked();
    await user.click(passkeys);
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Security settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toMatchObject({ emailMfaEnabled: true, webAuthnMfaEnabled: false });
  });
});
