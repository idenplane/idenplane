import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import ServiceAccountDetailPage from '../ServiceAccountDetailPage';
import ServiceAccountCreatePage from '../ServiceAccountCreatePage';
import type { ApiKey, ServiceAccount } from '../../../api/serviceAccounts';

const BASE = '/admin/realms/:name/service-accounts';

// What GET /service-accounts/:id returns: there is no allowedIps.
const account: ServiceAccount = {
  id: 'sa1',
  realmId: 'r1',
  name: 'billing-sync',
  description: null,
  enabled: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const restrictedKey: ApiKey = {
  id: 'k1',
  serviceAccountId: 'sa1',
  name: 'prod',
  keyPrefix: 'abcd1234',
  scopes: ['orders:read'],
  revoked: false,
  revokedAt: null,
  expiresAt: null,
  lastUsedAt: null,
  requestCount: 0,
  maxRequestsPerDay: 1000,
  maxRequestsPerMonth: null,
  rateLimitPerMinute: 60,
  requireIpRestriction: true,
  allowedIpRanges: ['10.0.0.0/8', '2001:db8::/32'],
  createdAt: '2026-11-01T00:00:00.000Z',
};

let keys: ApiKey[];
let bodies: { method: string; path: string; body: unknown }[];

beforeEach(() => {
  keys = [restrictedKey];
  bodies = [];
  const record = async (request: Request) => {
    const body = await request.json().catch(() => undefined);
    bodies.push({ method: request.method, path: new URL(request.url).pathname, body });
    return body as Record<string, unknown>;
  };
  server.use(
    http.get(`${BASE}/:id`, () => HttpResponse.json(account)),
    http.put(`${BASE}/:id`, async ({ request }) => {
      const body = await record(request);
      return HttpResponse.json({ ...account, ...body });
    }),
    http.post(BASE, async ({ request }) => {
      const body = await record(request);
      return HttpResponse.json({ ...account, ...body }, { status: 201 });
    }),
    http.get(`${BASE}/:id/api-keys`, () => HttpResponse.json(keys)),
    http.post(`${BASE}/:id/api-keys`, async ({ request }) => {
      const body = await record(request);
      const created = { ...restrictedKey, id: 'k2', name: null, scopes: [], ...body, plainKey: 'plain-new' };
      keys = [...keys, created];
      return HttpResponse.json(created, { status: 201 });
    }),
    http.put(`${BASE}/:id/api-keys/:keyId`, async ({ request }) => {
      const body = await record(request);
      keys = keys.map((k) => (k.id === 'k1' ? { ...k, ...body } as ApiKey : k));
      return HttpResponse.json(keys[0]);
    }),
    http.post(`${BASE}/:id/api-keys/:keyId/rotate`, () =>
      HttpResponse.json({
        newKey: { ...restrictedKey, id: 'k3', plainKey: 'plain-rotated' },
        oldKeyId: 'k1',
        gracePeriodEndsAt: '2026-11-30T12:00:00.000Z',
      }),
    ),
  );
});

function renderDetail() {
  return render(<ServiceAccountDetailPage />, {
    initialUrl: '/console/realms/test-realm/service-accounts/sa1',
    routePattern: '/console/realms/:name/service-accounts/:accountId',
  });
}

describe('ServiceAccountDetailPage', () => {
  it('renders an account as the server returns it, and saves it without allowedIps', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'billing-sync' });
    expect(screen.queryByLabelText(/allowed ips/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await screen.findByText(/updated successfully/i);
    expect(bodies).toEqual([
      {
        method: 'PUT',
        path: '/admin/realms/test-realm/service-accounts/sa1',
        body: { name: 'billing-sync', description: null, enabled: true },
      },
    ]);
  });

  it("shows each key's IP ranges and limits", async () => {
    renderDetail();
    const row = (await screen.findByText('abcd1234')).closest('tr')!;
    expect(row).toHaveTextContent('60/min · 1000/day · IP: 10.0.0.0/8, 2001:db8::/32');
    expect(within(row).getByText('Active')).toBeInTheDocument();
  });

  it('creates a key with its allowed IP ranges and every other restriction', async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.click(await screen.findByRole('button', { name: /generate api key/i }));

    await user.type(screen.getByLabelText(/^name$/i), 'ci');
    await user.type(screen.getByLabelText(/^scopes$/i), 'a, b');
    fireEvent.change(screen.getByLabelText(/expires at/i), { target: { value: '2027-01-01' } });
    await user.type(screen.getByLabelText(/rate limit/i), '30');
    await user.type(screen.getByLabelText(/max req \/ day/i), '500');
    await user.type(screen.getByLabelText(/max req \/ month/i), '9000');
    await user.click(screen.getByLabelText(/restrict by ip address/i));
    await user.type(screen.getByLabelText(/allowed ip ranges/i), '203.0.113.0/24\n2001:db8::/32');
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    expect(await screen.findByLabelText('New API key')).toHaveValue('plain-new');
    expect(bodies[0]).toEqual({
      method: 'POST',
      path: '/admin/realms/test-realm/service-accounts/sa1/api-keys',
      body: {
        name: 'ci',
        scopes: ['a', 'b'],
        expiresAt: '2027-01-01',
        rateLimitPerMinute: 30,
        maxRequestsPerDay: 500,
        maxRequestsPerMonth: 9000,
        requireIpRestriction: true,
        allowedIpRanges: ['203.0.113.0/24', '2001:db8::/32'],
      },
    });
  });

  it('flags an invalid range before sending anything', async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.click(await screen.findByRole('button', { name: /generate api key/i }));
    await user.type(screen.getByLabelText(/allowed ip ranges/i), '10.0.0.0/8\n10.0.0.0/33\noffice');

    expect(screen.getByRole('alert')).toHaveTextContent('10.0.0.0/33, office');
    expect(screen.getByLabelText(/allowed ip ranges/i)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: /^generate$/i })).toBeDisabled();
    expect(bodies).toEqual([]);
  });

  it("shows the server's 400 message", async () => {
    server.use(
      http.post(`${BASE}/:id/api-keys`, () =>
        HttpResponse.json(
          { statusCode: 400, message: ['allowedIpRanges[0]: not an IPv4 or IPv6 address or CIDR block'] },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await user.click(await screen.findByRole('button', { name: /generate api key/i }));
    await user.click(screen.getByRole('button', { name: /^generate$/i }));
    expect(await screen.findByText(/allowedIpRanges\[0\]: not an IPv4/)).toBeInTheDocument();
  });

  it("changes a key's IP ranges, keeping its other settings", async () => {
    const user = userEvent.setup();
    renderDetail();
    const row = (await screen.findByText('abcd1234')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: /^edit$/i }));

    const ranges = screen.getByLabelText(/allowed ip ranges/i);
    expect(ranges).toHaveValue('10.0.0.0/8\n2001:db8::/32');
    expect(screen.getByLabelText(/restrict by ip address/i)).toBeChecked();
    expect(screen.getByLabelText(/rate limit/i)).toHaveValue(60);

    await user.clear(ranges);
    await user.type(ranges, '192.168.0.0/16');
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      method: 'PUT',
      path: '/admin/realms/test-realm/service-accounts/sa1/api-keys/k1',
      body: {
        name: 'prod',
        scopes: ['orders:read'],
        rateLimitPerMinute: 60,
        maxRequestsPerDay: 1000,
        maxRequestsPerMonth: null,
        requireIpRestriction: true,
        allowedIpRanges: ['192.168.0.0/16'],
      },
    });
    // The list is reloaded and shows the new range.
    expect(await screen.findByText(/IP: 192\.168\.0\.0\/16/)).toBeInTheDocument();
  });

  it('shows the new secret after a rotation', async () => {
    const user = userEvent.setup();
    renderDetail();
    const row = (await screen.findByText('abcd1234')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: /^rotate$/i }));
    expect(await screen.findByLabelText('New API key')).toHaveValue('plain-rotated');
  });
});

describe('ServiceAccountCreatePage', () => {
  it('sends only the fields a service account has', async () => {
    const user = userEvent.setup();
    render(<ServiceAccountCreatePage />, {
      initialUrl: '/console/realms/test-realm/service-accounts/new',
      routePattern: '/console/realms/:name/service-accounts/new',
    });
    expect(screen.queryByLabelText(/allowed ips/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^name/i), 'billing-sync');
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].body).toEqual({ name: 'billing-sync' });
  });
});
