import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { STEP_UP_DONE_EVENT } from '../../../api/client';
import BlockedIpsPanel from '../BlockedIpsPanel';

const BASE = '/admin';

function blockedIp(ipAddress: string, minutes = 10) {
  return {
    ipAddress,
    lockedUntil: new Date(Date.now() + minutes * 60_000).toISOString(),
  };
}

describe('BlockedIpsPanel', () => {
  it('shows an empty state when no IP is blocked', async () => {
    render(<BlockedIpsPanel realmName="test-realm" />);
    expect(
      await screen.findByRole('heading', { name: /blocked ip addresses/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/no ip addresses are currently blocked/i),
    ).toBeInTheDocument();
  });

  it('lists blocked IPs with the time left', async () => {
    server.use(
      http.get(`${BASE}/realms/:name/brute-force/blocked-ips`, () =>
        HttpResponse.json([
          blockedIp('203.0.113.7', 5),
          blockedIp('2001:db8::7'),
        ]),
      ),
    );
    render(<BlockedIpsPanel realmName="test-realm" />);

    expect(await screen.findByText('203.0.113.7')).toBeInTheDocument();
    expect(screen.getByText('2001:db8::7')).toBeInTheDocument();
    expect(screen.getByText(/5m remaining/i)).toBeInTheDocument();
  });

  it('unblocks an IP and refreshes the list', async () => {
    let blocked = [blockedIp('2001:db8::7')];
    let unblockedPath: string | null = null;
    server.use(
      http.get(`${BASE}/realms/:name/brute-force/blocked-ips`, () =>
        HttpResponse.json(blocked),
      ),
      http.post(
        `${BASE}/realms/:name/brute-force/blocked-ips/:ip/unblock`,
        ({ request }) => {
          unblockedPath = new URL(request.url).pathname;
          blocked = [];
          return HttpResponse.json({ message: 'IP unblocked' });
        },
      ),
    );
    const user = userEvent.setup();
    render(<BlockedIpsPanel realmName="my-realm" />);

    await user.click(
      await screen.findByRole('button', { name: 'Unblock 2001:db8::7' }),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText(/no ip addresses are currently blocked/i),
    ).toBeInTheDocument();
    // The IPv6 colons travel encoded in the path.
    expect(unblockedPath).toBe(
      '/admin/realms/my-realm/brute-force/blocked-ips/2001%3Adb8%3A%3A7/unblock',
    );
  });

  it('shows an error when the unblock fails', async () => {
    server.use(
      http.get(`${BASE}/realms/:name/brute-force/blocked-ips`, () =>
        HttpResponse.json([blockedIp('203.0.113.7')]),
      ),
      http.post(
        `${BASE}/realms/:name/brute-force/blocked-ips/:ip/unblock`,
        () => HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    const user = userEvent.setup();
    render(<BlockedIpsPanel realmName="test-realm" />);

    await user.click(
      await screen.findByRole('button', { name: 'Unblock 203.0.113.7' }),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The server returned an error. Try again later.',
      ),
    );
  });
});

it('releases the confirmation during step-up and retries the address once after verification', async () => {
  const user = userEvent.setup();
  let requests = 0;
  server.use(
    http.get('/admin/realms/:name/brute-force/blocked-ips', () =>
      HttpResponse.json(requests < 2 ? [blockedIp('203.0.113.7')] : []),
    ),
    http.post('/admin/realms/:name/brute-force/blocked-ips/:ip/unblock', () => {
      if (++requests === 1)
        return HttpResponse.json(
          { code: 'admin_recent_mfa_required' },
          { status: 403 },
        );
      return new HttpResponse(null, { status: 204 });
    }),
  );
  render(<BlockedIpsPanel realmName="acme" />);
  const button = await screen.findByRole('button', {
    name: 'Unblock 203.0.113.7',
  });
  await user.click(button);
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
  await waitFor(() =>
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
  );
  expect(button).toBeDisabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  window.dispatchEvent(
    new CustomEvent(STEP_UP_DONE_EVENT, { detail: { ok: true } }),
  );
  await screen.findByText('IP address unblocked.');
  await screen.findByText(/No IP addresses are currently blocked/);
  expect(requests).toBe(2);
});
