import ServiceAccountListPage from '../ServiceAccountListPage';
import { vi, describe, it, expect, beforeEach } from 'vitest';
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
    bodies.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body,
    });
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
    http.get(`${BASE}/:id/metrics`, () =>
      HttpResponse.json({
        serviceAccountId: 'sa1',
        totalRequests: 42,
        lastUsedAt: '2026-11-12T00:00:00Z',
        keys: [{ ...restrictedKey, requestCount: 42 }],
      }),
    ),
    http.get(`${BASE}/:id/api-keys`, () => HttpResponse.json(keys)),
    http.post(`${BASE}/:id/api-keys`, async ({ request }) => {
      const body = await record(request);
      const created = {
        ...restrictedKey,
        id: 'k2',
        name: null,
        scopes: [],
        ...body,
      };
      keys = [...keys, created];
      return HttpResponse.json(
        { ...created, plainKey: 'plain-new' },
        { status: 201 },
      );
    }),
    http.put(`${BASE}/:id/api-keys/:keyId`, async ({ request }) => {
      const body = await record(request);
      keys = keys.map((k) =>
        k.id === 'k1' ? ({ ...k, ...body } as ApiKey) : k,
      );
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
    expect(row).toHaveTextContent(
      '60/min · 1000/day · IP: 10.0.0.0/8, 2001:db8::/32',
    );
    expect(within(row).getByText('Active')).toBeInTheDocument();
  });

  it('creates a key with its allowed IP ranges and every other restriction', async () => {
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole('button', { name: /generate api key/i }),
    );

    await user.type(screen.getByLabelText(/^name$/i), 'ci');
    await user.type(screen.getByLabelText(/^scopes$/i), 'a, b');
    fireEvent.change(screen.getByLabelText(/expires at/i), {
      target: { value: '2027-01-01' },
    });
    await user.type(screen.getByLabelText(/rate limit/i), '30');
    await user.type(screen.getByLabelText(/max req \/ day/i), '500');
    await user.type(screen.getByLabelText(/max req \/ month/i), '9000');
    await user.click(screen.getByLabelText(/restrict by ip address/i));
    await user.type(
      screen.getByLabelText(/allowed ip ranges/i),
      '203.0.113.0/24\n2001:db8::/32',
    );
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    expect(await screen.findByLabelText('New API key')).toHaveValue(
      'plain-new',
    );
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
    await user.click(
      await screen.findByRole('button', { name: /generate api key/i }),
    );
    await user.type(
      screen.getByLabelText(/allowed ip ranges/i),
      '10.0.0.0/8\n10.0.0.0/33\noffice',
    );

    expect(screen.getByRole('alert')).toHaveTextContent('10.0.0.0/33, office');
    expect(screen.getByLabelText(/allowed ip ranges/i)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('button', { name: /^generate$/i })).toBeDisabled();
    expect(bodies).toEqual([]);
  });

  it("shows the server's 400 message", async () => {
    server.use(
      http.post(`${BASE}/:id/api-keys`, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message: [
              'allowedIpRanges[0]: not an IPv4 or IPv6 address or CIDR block',
            ],
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole('button', { name: /generate api key/i }),
    );
    await user.click(screen.getByRole('button', { name: /^generate$/i }));
    expect(
      await screen.findByText(/allowedIpRanges\[0\]: not an IPv4/),
    ).toBeInTheDocument();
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
    expect(
      await screen.findByText(/IP: 192\.168\.0\.0\/16/),
    ).toBeInTheDocument();
  });

  it('shows the new secret after a rotation', async () => {
    const user = userEvent.setup();
    renderDetail();
    const row = (await screen.findByText('abcd1234')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: /^rotate$/i }));
    expect(screen.queryByLabelText('New API key')).not.toBeInTheDocument();
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Rotate',
      }),
    );
    expect(await screen.findByLabelText('New API key')).toHaveValue(
      'plain-rotated',
    );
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

it('shows aggregate and per-key token use and refreshes usage when revocation succeeds', async () => {
  const user = userEvent.setup();
  let calls = 0;
  let reads = 0;
  server.use(
    http.get(`${BASE}/:id/metrics`, () => {
      reads++;
      return HttpResponse.json({
        serviceAccountId: 'sa1',
        totalRequests: 123,
        lastUsedAt: null,
        keys: [{ ...restrictedKey, requestCount: 55 }],
      });
    }),
    http.post(`${BASE}/:id/api-keys/:keyId/revoke`, () => {
      if (++calls === 1)
        return HttpResponse.json({ message: 'Invalid code' }, { status: 400 });
      keys = [{ ...restrictedKey, revoked: true }];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  renderDetail();
  await screen.findByText('123');
  const row = (await screen.findByText('abcd1234')).closest('tr')!;
  expect(row).toHaveTextContent('55');
  await user.click(within(row).getByRole('button', { name: 'Revoke' }));
  expect(calls).toBe(0);
  const dialog = within(screen.getByRole('alertdialog'));
  await user.click(dialog.getByRole('button', { name: 'Revoke' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Invalid code');
  await user.click(dialog.getByRole('button', { name: 'Revoke' }));
  await screen.findByText('API key revoked.');
  expect(await screen.findByText('Revoked')).toBeInTheDocument();
  await waitFor(() => expect(reads).toBe(2));
});

it('keeps the account editable while usage fails and retries the metric read', async () => {
  const user = userEvent.setup();
  server.use(
    http.get(`${BASE}/:id/metrics`, () => HttpResponse.error(), { once: true }),
  );
  renderDetail();
  await screen.findByText('Could not load key usage.');
  const description = screen.getByLabelText('Description');
  await user.type(description, 'draft');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findAllByText('42')).toHaveLength(2);
  expect(description).toHaveValue('draft');
});

it('uses a local result for key creation, copy failures, retry and dismissal', async () => {
  const user = userEvent.setup();
  const copy = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockRejectedValueOnce(new Error('denied'))
    .mockResolvedValueOnce();
  const { queryClient } = renderDetail();
  await user.click(
    await screen.findByRole('button', { name: 'Generate API Key' }),
  );
  await user.click(screen.getByRole('button', { name: 'Generate' }));
  expect(await screen.findByLabelText('New API key')).toHaveValue('plain-new');
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Copy failed');
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  await screen.findByText('Copied!');
  expect(copy).toHaveBeenCalledWith('plain-new');
  document
    .querySelectorAll('[role="status"], [role="alert"], [aria-live]')
    .forEach((region) => expect(region.innerHTML).not.toContain('plain-new'));
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByLabelText('New API key')).not.toBeInTheDocument();
  await waitFor(() =>
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .some((m) => JSON.stringify(m.state.data)?.includes('plain-new')),
    ).toBe(false),
  );
  copy.mockRestore();
});

it('confirms disabling, allows cancellation and guards a repeated delete while the server responds', async () => {
  const user = userEvent.setup();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  server.use(
    http.delete(`${BASE}/:id`, async () => {
      calls++;
      await pending;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  renderDetail();
  await user.click(await screen.findByLabelText('Enabled'));
  await user.click(screen.getByRole('button', { name: 'Save Changes' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent(
    'Disable service account?',
  );
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(bodies).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  const confirm = screen.getByRole('button', { name: 'Confirm' });
  await user.dblClick(confirm);
  await waitFor(() => expect(calls).toBe(1));
  expect(confirm).toBeDisabled();
  finish();
  expect(
    await screen.findByText('Service account deleted.'),
  ).toBeInTheDocument();
});

it('retains edits and focuses a field rejected by the server', async () => {
  const user = userEvent.setup();
  server.use(
    http.put(`${BASE}/:id`, () =>
      HttpResponse.json(
        { message: ['name should not be empty'] },
        { status: 400 },
      ),
    ),
  );
  renderDetail();
  const name = await screen.findByLabelText(/^Name/);
  await user.type(name, '2');
  await user.click(screen.getByRole('button', { name: 'Save Changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'name should not be empty',
  );
  expect(name).toHaveFocus();
  expect(name).toHaveValue('billing-sync2');
  expect(name).toHaveAccessibleDescription('This field is required');
});

it('offers retry on a failed list and distinguishes a missing detail from network trouble', async () => {
  const user = userEvent.setup();
  server.use(
    http.get(BASE, () => HttpResponse.error(), { once: true }),
    http.get(BASE, () => HttpResponse.json([])),
    http.get(`${BASE}/:id`, () => new HttpResponse(null, { status: 404 })),
  );
  const list = render(<ServiceAccountListPage />, {
    initialUrl: '/console/realms/acme/service-accounts',
    routePattern: '/console/realms/:name/service-accounts',
  });
  await screen.findByText('Could not load service accounts.');
  expect(
    screen.queryByText('No service accounts configured.'),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('No service accounts configured.');
  list.unmount();
  renderDetail();
  expect(
    await screen.findByText('Service account not found.'),
  ).toBeInTheDocument();
});
