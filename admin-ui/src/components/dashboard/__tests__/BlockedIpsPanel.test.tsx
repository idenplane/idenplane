import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import BlockedIpsPanel from '../BlockedIpsPanel';

const BASE = '/admin';

function blockedIp(ipAddress: string, minutes = 10) {
  return { ipAddress, lockedUntil: new Date(Date.now() + minutes * 60_000).toISOString() };
}

describe('BlockedIpsPanel', () => {
  it('shows an empty state when no IP is blocked', async () => {
    render(<BlockedIpsPanel realmName="test-realm" />);
    expect(await screen.findByRole('heading', { name: /blocked ip addresses/i })).toBeInTheDocument();
    expect(await screen.findByText(/no ip addresses are currently blocked/i)).toBeInTheDocument();
  });

  it('lists blocked IPs with the time left', async () => {
    server.use(
      http.get(`${BASE}/realms/:name/brute-force/blocked-ips`, () =>
        HttpResponse.json([blockedIp('203.0.113.7', 5), blockedIp('2001:db8::7')]),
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
      http.get(`${BASE}/realms/:name/brute-force/blocked-ips`, () => HttpResponse.json(blocked)),
      http.post(`${BASE}/realms/:name/brute-force/blocked-ips/:ip/unblock`, ({ request }) => {
        unblockedPath = new URL(request.url).pathname;
        blocked = [];
        return HttpResponse.json({ message: 'IP unblocked' });
      }),
    );
    const user = userEvent.setup();
    render(<BlockedIpsPanel realmName="my-realm" />);

    await user.click(await screen.findByRole('button', { name: 'Unblock 2001:db8::7' }));

    expect(await screen.findByText(/no ip addresses are currently blocked/i)).toBeInTheDocument();
    // The IPv6 colons travel encoded in the path.
    expect(unblockedPath).toBe('/admin/realms/my-realm/brute-force/blocked-ips/2001%3Adb8%3A%3A7/unblock');
  });

  it('shows an error when the unblock fails', async () => {
    server.use(
      http.get(`${BASE}/realms/:name/brute-force/blocked-ips`, () =>
        HttpResponse.json([blockedIp('203.0.113.7')]),
      ),
      http.post(`${BASE}/realms/:name/brute-force/blocked-ips/:ip/unblock`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    const user = userEvent.setup();
    render(<BlockedIpsPanel realmName="test-realm" />);

    await user.click(await screen.findByRole('button', { name: 'Unblock 203.0.113.7' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('The IP address could not be unblocked.'),
    );
  });
});
