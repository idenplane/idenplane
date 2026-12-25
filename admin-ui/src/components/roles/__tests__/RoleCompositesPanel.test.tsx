import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import RoleCompositesPanel from '../RoleCompositesPanel';

const BASE = '/admin/realms/:name';

const role = (name: string, client: string | null = null) => ({
  id: `${client ?? 'realm'}-${name}`,
  realmId: 'realm-1',
  clientId: client ? `db-${client}` : null,
  name,
  description: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  client: client ? { clientId: client } : null,
});

describe('RoleCompositesPanel', () => {
  it('lists the roles a composite role contains, realm and client roles', async () => {
    server.use(
      http.get(`${BASE}/roles/:role/composites`, () =>
        HttpResponse.json([role('viewer'), role('invoice:read', 'billing')]),
      ),
      http.get(`${BASE}/roles`, () => HttpResponse.json([])),
      http.get(`${BASE}/clients`, () => HttpResponse.json([])),
    );
    render(
      <RoleCompositesPanel realmName="acme" roleName="manager" canWrite />,
    );

    expect(await screen.findByText('viewer')).toBeInTheDocument();
    expect(screen.getByText('billing / invoice:read')).toBeInTheDocument();
    // A composite role stays composite until its roles are removed.
    expect(screen.getByRole('switch')).toBeChecked();
    expect(screen.getByRole('switch')).toBeDisabled();
  });

  it('turns a plain role composite and adds a realm role to it', async () => {
    let added: unknown = null;
    server.use(
      http.get(`${BASE}/roles/:role/composites`, () => HttpResponse.json([])),
      http.get(`${BASE}/roles`, () =>
        HttpResponse.json([role('manager'), role('viewer')]),
      ),
      http.get(`${BASE}/clients`, () => HttpResponse.json([])),
      http.post(
        `${BASE}/roles/:role/composites`,
        async ({ request, params }) => {
          added = { role: params.role, body: await request.json() };
          return HttpResponse.json([role('viewer')]);
        },
      ),
    );
    const user = userEvent.setup();
    render(
      <RoleCompositesPanel realmName="acme" roleName="manager" canWrite />,
    );

    const toggle = await screen.findByRole('switch');
    expect(toggle).not.toBeChecked();
    await user.click(toggle);

    const picker = await screen.findByLabelText('Role to add');
    // The role itself is not offered.
    await waitFor(() =>
      expect(
        screen.getByRole('option', { name: 'viewer' }),
      ).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('option', { name: 'manager' }),
    ).not.toBeInTheDocument();
    await user.selectOptions(picker, 'viewer');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(added).toEqual({
        role: 'manager',
        body: { realmRoles: ['viewer'] },
      }),
    );
  });

  it('shows the server refusing a cycle', async () => {
    server.use(
      http.get(`${BASE}/roles/:role/composites`, () => HttpResponse.json([])),
      http.get(`${BASE}/roles`, () =>
        HttpResponse.json([role('a'), role('b')]),
      ),
      http.get(`${BASE}/clients`, () => HttpResponse.json([])),
      http.post(`${BASE}/roles/:role/composites`, () =>
        HttpResponse.json(
          {
            message:
              "A role being added already contains 'a' (directly or through other roles): adding it would create a cycle",
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(<RoleCompositesPanel realmName="acme" roleName="a" canWrite />);

    await user.click(await screen.findByRole('switch'));
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'b' })).toBeInTheDocument(),
    );
    await user.selectOptions(screen.getByLabelText('Role to add'), 'b');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText(/would create a cycle/)).toBeInTheDocument();
  });

  it('is read-only without write access', async () => {
    server.use(
      http.get(`${BASE}/roles/:role/composites`, () =>
        HttpResponse.json([role('viewer')]),
      ),
    );
    render(
      <RoleCompositesPanel
        realmName="acme"
        roleName="manager"
        canWrite={false}
      />,
    );

    expect(await screen.findByText('viewer')).toBeInTheDocument();
    expect(screen.queryByLabelText('Role to add')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /remove viewer/i }),
    ).not.toBeInTheDocument();
  });

  it('retries a failed read and confirms removal of the specific client role', async () => {
    const path = BASE + '/roles/:role/composites';
    let removed: unknown;
    server.use(
      http.get(path, () => new HttpResponse(null, { status: 503 }), {
        once: true,
      }),
      http.get(path, () =>
        HttpResponse.json(removed ? [] : [role('read', 'billing')]),
      ),
      http.get(BASE + '/clients', () => HttpResponse.json([])),
      http.get(BASE + '/roles', () => HttpResponse.json([])),
      http.delete(path, async ({ request }) => {
        removed = await request.json();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    render(
      <RoleCompositesPanel realmName="acme" roleName="manager" canWrite />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load associated roles.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove billing / read' }),
    );
    expect(removed).toBeUndefined();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('manager');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await screen.findByText('Associated role removed.');
    expect(removed).toEqual({
      clientRoles: [{ clientId: 'billing', roles: ['read'] }],
    });
  });
});
