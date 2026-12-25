import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeClient } from '../../../test/mocks/data';
import ClientRolesPage from '../ClientRolesPage';

const BASE = '/admin/realms/:name/clients/:id/roles';

const role = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `role-${name}`,
  realmId: 'realm-1',
  clientId: 'client-uuid',
  name,
  description: null,
  composite: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

function renderPage() {
  return render(<ClientRolesPage />, {
    initialUrl: '/console/realms/acme/clients/client-uuid/roles',
    routePattern: '/console/realms/:name/clients/:id/roles',
  });
}

describe('ClientRolesPage', () => {
  let roles: ReturnType<typeof role>[];

  beforeEach(() => {
    roles = [
      role('invoice:read', { description: 'Read invoices' }),
      role('invoice:write', { composite: true }),
    ];
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          makeClient({ id: 'client-uuid', clientId: 'billing' }),
        ),
      ),
      http.get(BASE, () => HttpResponse.json(roles)),
    );
  });

  it("lists the client's roles", async () => {
    renderPage();
    expect(await screen.findByText('invoice:read')).toBeInTheDocument();
    expect(screen.getByText('Read invoices')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(within(rows[2]).getByText('Yes')).toBeInTheDocument();
    expect(
      await screen.findByText('resource_access.billing.roles'),
    ).toBeInTheDocument();
  });

  it('creates a client role', async () => {
    let created: unknown = null;
    server.use(
      http.post(BASE, async ({ request, params }) => {
        created = { client: params.id, body: await request.json() };
        roles = [...roles, role('invoice:void')];
        return HttpResponse.json(role('invoice:void'), { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Create Role' }),
    );
    await user.type(screen.getByLabelText('Role Name'), 'invoice:void');
    await user.type(screen.getByLabelText('Description'), 'Void invoices');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(created).toEqual({
        client: 'client-uuid',
        body: { name: 'invoice:void', description: 'Void invoices' },
      }),
    );
    expect(await screen.findByText('invoice:void')).toBeInTheDocument();
    expect(await screen.findByText('Client role created.')).toBeVisible();
  });

  it('renames and describes a role', async () => {
    let patched: unknown = null;
    server.use(
      http.patch(`${BASE}/:role`, async ({ request, params }) => {
        patched = { role: params.role, body: await request.json() };
        return HttpResponse.json(role('invoices:read'));
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Edit invoice:read' }),
    );
    const nameField = screen.getByLabelText('Role Name');
    await user.clear(nameField);
    await user.type(nameField, 'invoices:read');
    const description = screen.getByLabelText('Description');
    await user.clear(description);
    await user.type(description, 'All invoices');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Client role saved.')).toBeVisible();
    await waitFor(() =>
      expect(patched).toEqual({
        role: 'invoice:read',
        body: { name: 'invoices:read', description: 'All invoices' },
      }),
    );
  });

  it('keeps rejected edits in place and focuses the invalid field', async () => {
    server.use(
      http.patch(BASE + '/:role', () =>
        HttpResponse.json({ message: 'name must be unique' }, { status: 400 }),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Edit invoice:read' }),
    );
    const field = screen.getByLabelText('Role Name');
    await user.type(field, '-new');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('name must be unique')).toBeVisible();
    expect(field).toHaveFocus();
    expect(field).toHaveValue('invoice:read-new');
  });

  it('locks the active role editor while the request is pending', async () => {
    let release!: () => void;
    const saving = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch(BASE + '/:role', async () => {
        await saving;
        return HttpResponse.json(roles[0]);
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Edit invoice:read' }),
    );
    const save = screen.getByRole('button', { name: 'Save' });
    await user.click(save);
    try {
      await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'));
      expect(screen.getByLabelText('Role Name')).toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Edit invoice:write' }),
      ).toBeDisabled();
    } finally {
      release();
    }
    expect(await screen.findByText('Client role saved.')).toBeVisible();
  });

  it('deletes a role after confirmation', async () => {
    let deleted: string | null = null;
    server.use(
      http.delete(`${BASE}/:role`, ({ params }) => {
        deleted = params.role as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Delete invoice:write' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(deleted).toBe('invoice:write'));
    expect(await screen.findByText('Client role deleted.')).toBeVisible();
  });

  it("opens a role's associated roles from the client's composites endpoint", async () => {
    let asked: string | null = null;
    server.use(
      http.get(`${BASE}/:role/composites`, ({ params }) => {
        asked = params.role as string;
        return HttpResponse.json([
          { ...role('viewer'), clientId: null, client: null },
        ]);
      }),
      http.get('/admin/realms/:name/roles', () => HttpResponse.json([])),
      http.get('/admin/realms/:name/clients', () => HttpResponse.json([])),
    );
    const user = userEvent.setup();
    renderPage();
    const buttons = await screen.findAllByRole('button', {
      name: 'Associated roles',
    });
    await user.click(buttons[1]);
    expect(await screen.findByText('viewer')).toBeInTheDocument();
    expect(asked).toBe('invoice:write');
  });
});
