import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeProxyApplicationView } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import ProxyApplicationCreatePage from '../ProxyApplicationCreatePage';

function renderCreate(realm = 'test-realm') {
  return render(<ProxyApplicationCreatePage />, {
    initialUrl: `/console/realms/${realm}/proxy-applications/new`,
    routePattern: '/console/realms/:name/proxy-applications/new',
  });
}

describe('ProxyApplicationCreatePage', () => {
  it('renders the form fields', async () => {
    renderCreate();
    expect(screen.getByLabelText(/^slug$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^name$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/oauth client/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/allowed redirect uris/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/cookie domain/i)).toBeInTheDocument();
  });

  it('previews the verify path the proxy will be pointed at', async () => {
    const user = userEvent.setup();
    renderCreate();

    await user.type(screen.getByLabelText(/^slug$/i), 'grafana');
    expect(
      screen.getByText(/\/realms\/test-realm\/proxy\/grafana\/verify/),
    ).toBeInTheDocument();
  });

  it('fills the cookie domain from the first redirect URI', async () => {
    const user = userEvent.setup();
    renderCreate();

    await user.type(
      screen.getByLabelText(/allowed redirect uris/i),
      'https://grafana.example.com/*',
    );

    expect(screen.getByLabelText(/cookie domain/i)).toHaveValue('.example.com');
  });

  it('stops suggesting once the admin edits the cookie domain themselves', async () => {
    const user = userEvent.setup();
    renderCreate();

    const cookieDomain = screen.getByLabelText(/cookie domain/i);
    await user.type(cookieDomain, '.custom.test');
    await user.type(
      screen.getByLabelText(/allowed redirect uris/i),
      'https://grafana.example.com/*',
    );

    expect(cookieDomain).toHaveValue('.custom.test');
  });

  it('lists the realm clients to pick from', async () => {
    renderCreate();
    await screen.findByRole('option', { name: /my-app/i });
    expect(
      screen.getByRole('option', { name: /public-app/i }),
    ).toBeInTheDocument();
  });

  it('keeps the form mounted while the client list is retried', async () => {
    let failed = true;
    server.use(
      http.get('/admin/realms/:name/clients', () =>
        failed
          ? HttpResponse.json({}, { status: 500 })
          : HttpResponse.json([{ id: 'db-app', clientId: 'app' }]),
      ),
    );
    const user = userEvent.setup();
    renderCreate();
    const submit = screen.getByRole('button', { name: 'Create Application' });
    await user.type(screen.getByLabelText('Name'), 'Reports');
    expect(submit).toBeDisabled();
    failed = false;
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('option', { name: 'app' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Reports');
    expect(submit).toBeEnabled();
  });

  it('sends the allowed roles and groups, one per line', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post(
        '/admin/realms/:name/proxy-applications',
        async ({ request }) => {
          body = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(makeProxyApplicationView(), {
            status: 201,
          });
        },
      ),
    );
    const user = userEvent.setup();
    renderCreate();

    await user.type(screen.getByLabelText(/^slug$/i), 'grafana');
    await user.type(screen.getByLabelText(/^name$/i), 'Grafana');
    await screen.findByRole('option', { name: /my-app/i });
    await user.selectOptions(screen.getByLabelText(/oauth client/i), 'my-app');
    await user.type(
      screen.getByLabelText(/allowed redirect uris/i),
      'https://grafana.example.com/*',
    );
    await user.type(
      screen.getByLabelText(/allowed roles/i),
      'admin{enter}{enter} my-app:viewer ',
    );
    await user.type(screen.getByLabelText(/allowed groups/i), '/ops');
    await user.click(
      screen.getByRole('button', { name: /create application/i }),
    );

    await waitFor(() => expect(body).toBeDefined());
    expect(body).toMatchObject({
      cookieTtl: 28800,
      userHeader: 'X-Forwarded-User',
      emailHeader: 'X-Forwarded-Email',
      nameHeader: 'X-Forwarded-Preferred-Username',
      groupsHeader: 'X-Forwarded-Groups',
    });
    expect(body!.allowedRoles).toEqual(['admin', 'my-app:viewer']);
    expect(body!.allowedGroups).toEqual(['/ops']);
  });

  it('renders the submit and cancel actions', () => {
    renderCreate();
    expect(
      screen.getByRole('button', { name: /create application/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
  });
});
