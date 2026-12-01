import { describe, it, expect } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import RegistrationSettingsPage from '../RegistrationSettingsPage';

function serveRealm(registrationAllowed: boolean) {
  server.use(
    http.get('/admin/realms/:name', ({ params }) =>
      HttpResponse.json(makeRealm({ name: params.name as string, registrationAllowed })),
    ),
  );
}

function renderPage() {
  render(<RegistrationSettingsPage />, {
    initialUrl: '/console/realms/acme/registration-settings',
    routePattern: '/console/realms/:name/registration-settings',
  });
}

describe('RegistrationSettingsPage sign-up link', () => {
  it('links to the public sign-up entry when self-registration is on', async () => {
    serveRealm(true);
    renderPage();
    const link = await screen.findByRole('link', { name: '/console/register/acme' });
    expect(link).toHaveAttribute('href', '/console/register/acme');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows no sign-up link when self-registration is off', async () => {
    serveRealm(false);
    renderPage();
    await screen.findByRole('heading', { name: 'Registration Settings' });
    expect(screen.queryByRole('link', { name: /console\/register/ })).toBeNull();
  });
});

describe('RegistrationSettingsPage CAPTCHA on sign-in and password reset', () => {
  function serveCaptchaRealm(overrides: Record<string, unknown>) {
    server.use(
      http.get('/admin/realms/:name', ({ params }) =>
        HttpResponse.json(makeRealm({ name: params.name as string, ...overrides })),
      ),
    );
  }

  it('shows the provider settings and the failure threshold when only the sign-in CAPTCHA is on', async () => {
    serveCaptchaRealm({
      captchaEnabled: false,
      captchaOnLogin: true,
      captchaLoginAfterFailures: 5,
      captchaProvider: 'hcaptcha',
      hcaptchaSiteKey: 'hc-site',
    });
    renderPage();
    const threshold = await screen.findByLabelText('Failed sign-ins before CAPTCHA');
    expect(threshold).toHaveValue(5);
    expect(screen.getByRole('checkbox', { name: /sign-in after failed attempts/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Enable CAPTCHA on registration' })).not.toBeChecked();
    expect(screen.getByRole('combobox')).toHaveValue('hcaptcha');
  });

  it('hides the threshold and the provider settings while no page uses CAPTCHA', async () => {
    serveCaptchaRealm({ captchaEnabled: false, captchaOnLogin: false, captchaOnResetPassword: false });
    renderPage();
    const reset = await screen.findByRole('checkbox', { name: /forgot-password page/ });
    expect(reset).not.toBeChecked();
    expect(screen.queryByLabelText('Failed sign-ins before CAPTCHA')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('shows the provider settings when the forgot-password CAPTCHA is turned on', async () => {
    serveCaptchaRealm({ captchaEnabled: false, captchaOnLogin: false, captchaOnResetPassword: false });
    renderPage();
    const reset = await screen.findByRole('checkbox', { name: /forgot-password page/ });
    fireEvent.click(reset);
    expect(reset).toBeChecked();
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    expect(screen.queryByLabelText('Failed sign-ins before CAPTCHA')).toBeNull();
  });
});
