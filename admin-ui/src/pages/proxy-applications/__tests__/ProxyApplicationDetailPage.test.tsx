import { describe, it, expect } from 'vitest';
import { screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import {
  makeProxyApplication,
  makeProxyApplicationView,
} from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import ProxyApplicationDetailPage from '../ProxyApplicationDetailPage';

function renderDetail(realm = 'test-realm', slug = 'grafana') {
  return render(<ProxyApplicationDetailPage />, {
    initialUrl: `/console/realms/${realm}/proxy-applications/${slug}`,
    routePattern: '/console/realms/:name/proxy-applications/:slug',
  });
}

describe('ProxyApplicationDetailPage', () => {
  it('shows the application name and slug', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });
    expect(screen.getByText('grafana')).toBeInTheDocument();
  });

  it('shows the forward-auth endpoint the proxy is pointed at', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });
    expect(
      screen.getByText('/realms/test-realm/proxy/grafana/verify'),
    ).toBeInTheDocument();
  });

  it('lists the identity headers, since the proxy must be told to copy them', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });
    expect(screen.getByText('X-Forwarded-User')).toBeInTheDocument();
    expect(screen.getByText('X-Forwarded-Groups')).toBeInTheDocument();
  });

  it('shows the allowed redirect URIs', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });
    expect(
      screen.getByText('https://grafana.example.com/*'),
    ).toBeInTheDocument();
  });

  // The failure this page exists to prevent: a callback URL that was never
  // added to the OAuth client. It breaks login at the final redirect, long
  // after the admin has stopped looking.
  it('warns, in an alert, when the callback URL is not registered', async () => {
    server.use(
      http.get('/admin/realms/:name/proxy-applications/:slug', () =>
        HttpResponse.json(
          makeProxyApplicationView({ callbackRegistered: false }),
        ),
      ),
    );

    renderDetail();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/callback url is not registered/i);
    expect(alert).toHaveTextContent(/grafana-proxy/);
  });

  it('does not warn when the callback URL is registered', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });
    expect(
      screen.queryByText(/callback url is not registered/i),
    ).not.toBeInTheDocument();
  });

  it('offers Disable for an enabled application', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });
    expect(
      screen.getByRole('button', { name: /^disable$/i }),
    ).toBeInTheDocument();
  });

  it('offers Enable for a disabled application', async () => {
    server.use(
      http.get('/admin/realms/:name/proxy-applications/:slug', () =>
        HttpResponse.json(
          makeProxyApplicationView({
            application: makeProxyApplication({ enabled: false }),
          }),
        ),
      ),
    );

    renderDetail();
    expect(
      await screen.findByRole('button', { name: /^enable$/i }),
    ).toBeInTheDocument();
  });

  it('updates the enabled state and announces the new status', async () => {
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Disable' }));
    expect(
      await screen.findByText('Proxy application disabled.'),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Enable' }));
    expect(await screen.findByText('Proxy application enabled.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Disable' })).toBeEnabled();
  });

  it('says any signed-in user may use an application without access rules', async () => {
    renderDetail();
    expect(
      await screen.findByText(/any signed-in user of the realm may use/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/allowed roles/i)).toHaveValue('');
  });

  it('shows the access rules of an application that has them', async () => {
    server.use(
      http.get('/admin/realms/:name/proxy-applications/:slug', () =>
        HttpResponse.json(
          makeProxyApplicationView({
            application: makeProxyApplication({
              allowedRoles: ['admin', 'grafana-proxy:editor'],
              allowedGroups: ['/ops'],
            }),
          }),
        ),
      ),
    );

    renderDetail();
    expect(
      await screen.findByText(/only users with one of these roles/i),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText(/allowed roles/i)).toHaveValue(
        'admin\ngrafana-proxy:editor',
      ),
    );
    expect(screen.getByLabelText(/allowed groups/i)).toHaveValue('/ops');
  });

  it('saves edited access rules', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.put(
        '/admin/realms/:name/proxy-applications/:slug',
        async ({ request }) => {
          body = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(makeProxyApplicationView());
        },
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });

    await user.type(screen.getByLabelText(/allowed roles/i), 'admin');
    await user.click(
      screen.getByRole('button', { name: /save access rules/i }),
    );

    await waitFor(() => expect(body).toBeDefined());
    expect(body).toEqual({ allowedRoles: ['admin'], allowedGroups: [] });
    expect(await screen.findByText(/access rules saved/i)).toBeVisible();
  });

  it('associates nested access errors with the correct list and keeps the draft', async () => {
    server.use(
      http.put('/admin/realms/:name/proxy-applications/:slug', () =>
        HttpResponse.json(
          {
            message: 'Choose an existing group',
            errors: [{ path: 'allowedGroups[0]', message: 'Unknown group' }],
          },
          { status: 400 },
        ),
      ),
    );
    renderDetail();
    const field = await screen.findByLabelText('Allowed Groups');
    fireEvent.change(field, { target: { value: '/ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save access rules' }));
    expect(await screen.findByText('Choose an existing group')).toBeVisible();
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription('Choose an existing group');
    expect(field).toHaveValue('/ops');
  });

  it('maps the stored client ID and saves settings separately from the slug and access rules', async () => {
    const application = makeProxyApplication({ clientId: 'client-1' });
    const path = '/admin/realms/test-realm/proxy-applications/grafana';
    let body: unknown;
    server.use(
      http.get(path, () =>
        HttpResponse.json(makeProxyApplicationView({ application })),
      ),
      http.put(path, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          makeProxyApplicationView({
            application: {
              ...application,
              name: 'Dashboards',
              clientId: 'client-2',
            },
            callbackRegistered: false,
          }),
        );
      }),
    );
    renderDetail();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Edit configuration' }),
    );
    await screen.findByRole('option', { name: /my-app/i });
    const client = screen.getByLabelText('OAuth Client');
    expect(client).toHaveValue('my-app');
    expect(screen.queryByLabelText('Slug')).toBeNull();
    fireEvent.change(client, { target: { value: 'public-app' } });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Dashboards' },
    });
    fireEvent.change(screen.getByLabelText('User'), {
      target: { value: 'X-Identity' },
    });
    fireEvent.change(screen.getByLabelText(/Session lifetime/), {
      target: { value: '600' },
    });
    fireEvent.change(screen.getByLabelText('Allowed Redirect URIs'), {
      target: {
        value: 'https://dash.example.com/*\n\nhttps://dash.example.com/login',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(await screen.findByText('Proxy configuration saved.')).toBeVisible();
    expect(body).toEqual({
      name: 'Dashboards',
      clientId: 'public-app',
      cookieDomain: '.example.com',
      cookieTtl: 600,
      userHeader: 'X-Identity',
      emailHeader: application.emailHeader,
      nameHeader: application.nameHeader,
      groupsHeader: application.groupsHeader,
      allowedRedirectUris: [
        'https://dash.example.com/*',
        'https://dash.example.com/login',
      ],
    });
    expect(screen.getByText(/callback url is not registered/i)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Dashboards' })).toBeVisible();
  });

  it('keeps rejected edits and focuses the invalid input without resubmitting the database ID', async () => {
    let body: unknown;
    server.use(
      http.put(
        '/admin/realms/:realm/proxy-applications/:slug',
        async ({ request }) => {
          body = await request.json();
          return HttpResponse.json(
            {
              message:
                "cookieDomain '.other.example' does not cover 'grafana.example.com'.",
            },
            { status: 400 },
          );
        },
      ),
    );
    renderDetail();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Edit configuration' }),
    );
    await screen.findByRole('option', { name: /my-app/i });
    const domain = screen.getByLabelText('Cookie Domain');
    fireEvent.change(domain, { target: { value: '.other.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(
      await screen.findByText(/cookieDomain .* does not cover/),
    ).toBeVisible();
    expect(domain).toHaveFocus();
    expect(domain).toHaveValue('.other.example');
    expect(body).not.toHaveProperty('clientId');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Cookie Domain')).toBeNull();
  });

  it('holds a failed deletion in the confirmation dialog and permits a retry', async () => {
    let calls = 0;
    server.use(
      http.delete('/admin/realms/:name/proxy-applications/:slug', () => {
        calls++;
        return calls === 1
          ? HttpResponse.json({}, { status: 409 })
          : new HttpResponse(null, { status: 204 });
      }),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('alertdialog');
    expect(calls).toBe(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /conflict/i,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Proxy application deleted.')).toBeVisible();
    expect(calls).toBe(2);
  });

  it('reports how many sessions were revoked', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'Grafana' });

    await user.click(
      screen.getByRole('button', { name: /revoke all sessions/i }),
    );

    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm',
      }),
    );
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(/revoked 2 sessions/i);
  });
});
