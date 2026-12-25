import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeClient } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import TokenExchangePanel from '../TokenExchangePanel';
import type { Client } from '../../../types';

const URN = 'urn:ietf:params:oauth:grant-type:token-exchange';

function renderPanel(client: Partial<Client> = {}, canWrite = true) {
  return render(
    <TokenExchangePanel
      realm="test-realm"
      client={makeClient(client)}
      canWrite={canWrite}
    />,
  );
}

function captureUpdate(): { body: Record<string, unknown> | null } {
  const captured: { body: Record<string, unknown> | null } = { body: null };
  server.use(
    http.put('*/admin/realms/:name/clients/:id', async ({ request }) => {
      captured.body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(makeClient(captured.body as Partial<Client>));
    }),
  );
  return captured;
}

describe('TokenExchangePanel', () => {
  it('is not offered to a public client', () => {
    renderPanel({ clientType: 'PUBLIC' });
    expect(
      screen.getByText('Only a confidential client can exchange tokens.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText('Allow token exchange'),
    ).not.toBeInTheDocument();
  });

  it('enables token exchange for a chosen audience', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    renderPanel();

    expect(screen.getByLabelText('Allow token exchange')).not.toBeChecked();
    await user.click(screen.getByLabelText('Allow token exchange'));
    await user.click(await screen.findByLabelText('public-app'));
    // The client itself is not a candidate audience.
    expect(screen.queryByLabelText('my-app')).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Save token exchange' }),
    );

    expect(
      await screen.findByText('Token exchange settings saved.'),
    ).toBeInTheDocument();
    expect(captured.body).toEqual({
      grantTypes: ['authorization_code', URN],
      tokenExchangeAudiences: ['public-app'],
    });
  });

  it('seeds from the client and clears the audiences when disabled', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    renderPanel({
      grantTypes: ['authorization_code', URN],
      tokenExchangeAudiences: ['public-app'],
    });

    expect(screen.getByLabelText('Allow token exchange')).toBeChecked();
    expect(await screen.findByLabelText('public-app')).toBeChecked();
    await user.click(screen.getByLabelText('Allow token exchange'));
    await user.click(
      screen.getByRole('button', { name: 'Save token exchange' }),
    );

    await waitFor(() =>
      expect(captured.body).toEqual({
        grantTypes: ['authorization_code'],
        tokenExchangeAudiences: [],
      }),
    );
  });

  it('preserves the selected audiences on a refused save', async () => {
    server.use(
      http.put('*/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          { message: 'Audience is unavailable' },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderPanel({ grantTypes: [URN], tokenExchangeAudiences: ['public-app'] });
    await screen.findByLabelText('public-app');
    await user.click(
      screen.getByRole('button', { name: 'Save token exchange' }),
    );
    expect(await screen.findByText('Audience is unavailable')).toBeVisible();
    expect(screen.getByLabelText('public-app')).toBeChecked();
  });

  it('is read-only without write access', () => {
    renderPanel({}, false);
    expect(screen.getByLabelText('Allow token exchange')).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Save token exchange' }),
    ).toBeDisabled();
  });
});
