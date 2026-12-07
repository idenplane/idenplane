import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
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

  it("shows the server's reason when creating fails, not axios's status text", async () => {
    server.use(
      http.post('/admin/realms/:name/webhooks', () =>
        HttpResponse.json(
          { statusCode: 400, message: ['url must use https'], error: 'Bad Request' },
          { status: 400 },
        ),
      ),
    );
    render(<WebhookCreatePage />, {
      initialUrl: '/console/realms/test-realm/webhooks/new',
      routePattern: '/console/realms/:name/webhooks/new',
    });

    await userEvent.type(screen.getByLabelText(/^URL/), 'https://example.com/hook');
    await userEvent.type(screen.getByLabelText(/^Secret/), 'a-signing-secret');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'user.login' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('url must use https')).toBeInTheDocument();
    expect(screen.queryByText(/Request failed with status code/)).not.toBeInTheDocument();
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

describe('webhook event descriptions', () => {
  afterEach(() => resetI18nForTests());

  const renderCreate = () =>
    render(<WebhookCreatePage />, {
      initialUrl: '/console/realms/test-realm/webhooks/new',
      routePattern: '/console/realms/:name/webhooks/new',
    });
  const description = async (name: string) =>
    (await screen.findByRole('checkbox', { name })).closest('label')?.getAttribute('title');

  it("describes each event type in the console's language, and a type it does not know with the server's text", async () => {
    server.use(
      http.get('/admin/realms/:name/webhooks/event-types', () =>
        HttpResponse.json([
          ...EVENT_TYPES,
          { type: 'user.something_new', category: 'login', description: 'Something new happened' },
        ]),
      ),
    );
    await setLanguage('ar');
    renderCreate();

    expect(await description('user.created')).toBe('أنشأ مسؤول (أو SCIM) مستخدمًا');
    expect(await description('nhi.credential.rotation_due')).toBe('بلغت بيانات اعتماد هوية غير بشرية حد التدوير');
    // The event type itself stays as the server names it.
    expect(checkbox('user.created').closest('label')).toHaveTextContent('user.created');
    // A type added on the server before the console knows it is never blank.
    expect(await description('user.something_new')).toBe('Something new happened');
  });

  it('describes each event type in English with the text the server uses', async () => {
    server.use(http.get('/admin/realms/:name/webhooks/event-types', () => HttpResponse.json(EVENT_TYPES)));
    renderCreate();

    expect(await description('user.login')).toBe('A user signed in (also through an external identity provider)');
    expect(await description('role.assigned')).toBe('An admin granted roles to a user or a group');
  });
});
