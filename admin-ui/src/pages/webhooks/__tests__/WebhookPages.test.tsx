import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import WebhookCreatePage from '../WebhookCreatePage';
import WebhookDetailPage from '../WebhookDetailPage';

const EVENT_TYPES = [
  { type: 'user.login', category: 'login', description: 'A user signed in' },
  { type: 'user.registered', category: 'registration', description: 'A user registered' },
  { type: 'user.created', category: 'admin', description: 'An admin created a user' },
  { type: 'role.assigned', category: 'admin', description: 'An admin granted roles' },
  { type: 'nhi.credential.rotation_due', category: 'nhi', description: 'A credential is due for rotation' },
];

const checkbox = (name: string) => screen.getByRole('checkbox', { name });

describe('webhook pages', () => {
  beforeEach(() => {
    server.use(
      http.get('/admin/realms/:name/webhooks/event-types', () => HttpResponse.json(EVENT_TYPES)),
    );
  });

  it('builds the create form from the server list, with wildcards', async () => {
    render(<WebhookCreatePage />, {
      initialUrl: '/console/realms/test-realm/webhooks/new',
      routePattern: '/console/realms/:name/webhooks/new',
    });

    expect(await screen.findByRole('checkbox', { name: 'user.login' })).toBeInTheDocument();
    for (const name of ['user.registered', 'user.created', 'role.assigned', 'nhi.credential.rotation_due']) {
      expect(checkbox(name)).toBeInTheDocument();
    }
    for (const name of ['*', 'user.*', 'role.*', 'nhi.*']) {
      expect(checkbox(name)).toBeInTheDocument();
    }
    // The old hardcoded names the server never sent are gone.
    expect(screen.queryByRole('checkbox', { name: 'user.login.failed' })).not.toBeInTheDocument();
    expect(screen.getByText('Admin changes')).toBeInTheDocument();
  });

  it('sends a wildcard, and shows the types it covers as included', async () => {
    let sent: unknown = null;
    server.use(
      http.post('/admin/realms/:name/webhooks', async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ id: 'wh-1' }, { status: 201 });
      }),
    );
    render(<WebhookCreatePage />, {
      initialUrl: '/console/realms/test-realm/webhooks/new',
      routePattern: '/console/realms/:name/webhooks/new',
    });

    await userEvent.type(screen.getByLabelText(/^URL/), 'https://example.com/hook');
    await userEvent.type(screen.getByLabelText(/^Secret/), 'a-signing-secret');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'user.*' }));
    await userEvent.click(checkbox('role.assigned'));

    expect(checkbox('user.login')).toBeChecked();
    expect(checkbox('user.login')).toBeDisabled();
    expect(checkbox('role.assigned')).not.toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await vi.waitFor(() =>
      expect(sent).toMatchObject({ eventTypes: ['user.*', 'role.assigned'] }),
    );
  });

  it('keeps entries that are not in the list visible on edit, marking the ones never sent', async () => {
    server.use(
      http.get('/admin/realms/:name/webhooks/:id', ({ params }) =>
        params.id === 'event-types'
          ? HttpResponse.json(EVENT_TYPES)
          : HttpResponse.json({
              id: 'wh-1',
              realmId: 'r1',
              url: 'https://example.com/hook',
              description: null,
              enabled: true,
              eventTypes: ['user.login', 'user.login.failed', 'nhi.credential.*'],
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            }),
      ),
      http.get('/admin/realms/:name/webhooks/:id/deliveries', () => HttpResponse.json([])),
    );
    render(<WebhookDetailPage />, {
      initialUrl: '/console/realms/test-realm/webhooks/wh-1',
      routePattern: '/console/realms/:name/webhooks/:webhookId',
    });

    const others = await screen.findByTestId('webhook-other-event-types');
    expect(others).toHaveTextContent('user.login.failed');
    expect(others).toHaveTextContent('nhi.credential.*');
    expect(screen.getAllByText('(never sent)')).toHaveLength(1);
    expect(checkbox('user.login')).toBeChecked();
    expect(checkbox('user.login.failed')).toBeChecked();
    expect(checkbox('nhi.credential.rotation_due')).toBeChecked();
  });
});
