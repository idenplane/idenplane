import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import TokenSettingsForm from '../TokenSettingsForm';

describe('TokenSettingsForm', () => {
  it('seeds fields from the realm prop', () => {
    render(
      <TokenSettingsForm
        realm={makeRealm({ accessTokenLifespan: 600, refreshTokenLifespan: 3600, offlineTokenLifespan: 86400 })}
      />,
    );
    expect(screen.getByDisplayValue('600')).toBeInTheDocument();
    expect(screen.getByDisplayValue('3600')).toBeInTheDocument();
    expect(screen.getByDisplayValue('86400')).toBeInTheDocument();
  });

  it('shows the idle timeout as off by default, and its duration when set', () => {
    const { unmount } = render(<TokenSettingsForm realm={makeRealm({ ssoSessionIdleTimeout: 0 })} />);
    expect(screen.getByLabelText('SSO Session Idle Timeout')).toHaveValue(0);
    expect(screen.getByText('Off')).toBeInTheDocument();
    unmount();

    render(<TokenSettingsForm realm={makeRealm({ ssoSessionIdleTimeout: 900 })} />);
    expect(screen.getByLabelText('SSO Session Idle Timeout')).toHaveValue(900);
    expect(screen.queryByText('Off')).not.toBeInTheDocument();
  });

  it('shows the remember-me settings, with what 0 means', () => {
    const { unmount } = render(<TokenSettingsForm realm={makeRealm({})} />);
    expect(screen.getByLabelText('Remember Me Session Lifespan')).toHaveValue(2592000);
    expect(screen.getByLabelText('Remember Me Idle Timeout')).toHaveValue(0);
    expect(screen.getByText('Same as idle timeout')).toBeInTheDocument();
    unmount();

    render(
      <TokenSettingsForm
        realm={makeRealm({ ssoSessionMaxLifespanRememberMe: 0, ssoSessionIdleTimeoutRememberMe: 86400 })}
      />,
    );
    expect(screen.getByLabelText('Remember Me Session Lifespan')).toHaveValue(0);
    expect(screen.getByText('Remember me off')).toBeInTheDocument();
    expect(screen.getByLabelText('Remember Me Idle Timeout')).toHaveValue(86400);
    expect(screen.queryByText('Same as idle timeout')).not.toBeInTheDocument();
  });

  it('submits changed remember-me settings', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(<TokenSettingsForm realm={makeRealm({ name: 'my-realm' })} />);

    const lifespan = screen.getByLabelText('Remember Me Session Lifespan');
    await user.clear(lifespan);
    await user.type(lifespan, '1209600');
    const idle = screen.getByLabelText('Remember Me Idle Timeout');
    await user.clear(idle);
    await user.type(idle, '86400');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Token settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toEqual(
      expect.objectContaining({
        ssoSessionMaxLifespanRememberMe: 1209600,
        ssoSessionIdleTimeoutRememberMe: 86400,
      }),
    );
  });

  it('submits only the token fields and shows a success banner', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(
      <TokenSettingsForm
        realm={makeRealm({
          name: 'my-realm',
          accessTokenLifespan: 600,
          refreshTokenLifespan: 3600,
          offlineTokenLifespan: 86400,
          ssoSessionIdleTimeout: 1800,
          ssoSessionMaxLifespanRememberMe: 1209600,
          ssoSessionIdleTimeoutRememberMe: 0,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Token settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toEqual({
      accessTokenLifespan: 600,
      refreshTokenLifespan: 3600,
      offlineTokenLifespan: 86400,
      ssoSessionIdleTimeout: 1800,
      ssoSessionMaxLifespanRememberMe: 1209600,
      ssoSessionIdleTimeoutRememberMe: 0,
      requirePushedAuthorizationRequests: false,
      parRequestUriLifespan: 60,
      dpopNonceRequired: false,
    });
  });

  it('shows the realm default signing algorithm and sends it only when changed', async () => {
    const bodies: Record<string, unknown>[] = [];
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        return HttpResponse.json(makeRealm(body));
      }),
    );
    const user = userEvent.setup();
    render(<TokenSettingsForm realm={makeRealm({ name: 'my-realm' })} />);
    const select = screen.getByLabelText('Token Signing Algorithm');
    expect(select).toHaveValue('RS256');
    expect(screen.getByText(/EdDSA is not supported by some client libraries/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await screen.findByText('Token settings updated successfully.');
    expect(bodies[0]).not.toHaveProperty('defaultSigningAlg');

    await user.selectOptions(select, 'EdDSA');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual(expect.objectContaining({ defaultSigningAlg: 'EdDSA' }));
  });

  it('shows why the server refused the algorithm', async () => {
    server.use(
      http.put('/admin/realms/:name', () =>
        HttpResponse.json({ message: 'The realm has no active ES256 key' }, { status: 400 }),
      ),
    );
    const user = userEvent.setup();
    render(<TokenSettingsForm realm={makeRealm({ name: 'my-realm' })} />);
    await user.selectOptions(screen.getByLabelText('Token Signing Algorithm'), 'ES256');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText(/The realm has no active ES256 key/)).toBeInTheDocument();
  });

  it('bounds the PAR lifespan input and displays a legacy maximum as 599', () => {
    render(
      <TokenSettingsForm realm={makeRealm({ parRequestUriLifespan: 600 })} />,
    );
    const lifespan = screen.getByLabelText('Request URI Lifespan');
    expect(lifespan).toHaveAttribute('max', '599');
    expect(lifespan).toHaveValue(599);
  });

  it('shows and submits the pushed authorization request settings', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(<TokenSettingsForm realm={makeRealm({ name: 'my-realm' })} />);

    const required = screen.getByLabelText('Require pushed authorization requests');
    expect(required).not.toBeChecked();
    const lifespan = screen.getByLabelText('Request URI Lifespan');
    expect(lifespan).toHaveValue(60);

    await user.click(required);
    await user.clear(lifespan);
    await user.type(lifespan, '120');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Token settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toEqual(
      expect.objectContaining({
        requirePushedAuthorizationRequests: true,
        parRequestUriLifespan: 120,
      }),
    );
  });

  it('leaves DPoP nonces off by default, and saves them when turned on', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(<TokenSettingsForm realm={makeRealm({ name: 'my-realm' })} />);
    const nonce = screen.getByLabelText('Require a DPoP nonce');
    expect(nonce).not.toBeChecked();

    await user.click(nonce);
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Token settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toEqual(expect.objectContaining({ dpopNonceRequired: true }));
  });

  it('shows a realm that requires DPoP nonces', () => {
    render(<TokenSettingsForm realm={makeRealm({ dpopNonceRequired: true })} />);
    expect(screen.getByLabelText('Require a DPoP nonce')).toBeChecked();
  });
});
