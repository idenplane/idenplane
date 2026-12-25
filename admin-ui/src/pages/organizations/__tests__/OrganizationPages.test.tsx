import { describe, it, expect } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import OrganizationCreatePage from '../OrganizationCreatePage';
import OrganizationListPage from '../OrganizationListPage';

const path = '/admin/realms/test-realm/organizations';
const route = {
  initialUrl: '/console/realms/test-realm/organizations',
  routePattern: '/console/realms/:name/organizations',
};

describe('Organization pages', () => {
  it('keeps portal access unchanged on refusal and announces success after a retry', async () => {
    let enabled = false;
    const realm = '/admin/realms/test-realm';
    server.use(
      http.get(path, () => HttpResponse.json([])),
      http.get(realm, () =>
        HttpResponse.json({
          name: 'test-realm',
          orgAdminPortalEnabled: enabled,
        }),
      ),
      http.put(
        realm,
        () =>
          HttpResponse.json(
            { message: 'Cannot enable the portal.' },
            { status: 400 },
          ),
        { once: true },
      ),
      http.put(realm, () => {
        enabled = true;
        return HttpResponse.json({
          name: 'test-realm',
          orgAdminPortalEnabled: true,
        });
      }),
    );
    render(<OrganizationListPage />, route);
    const toggle = await screen.findByRole('button', {
      name: 'Turn on portal',
    });
    fireEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cannot enable the portal.',
    );
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);
    expect(
      await screen.findByText('Organization portal settings saved.'),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Turn off portal' }),
    ).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers a retry after a failed list load and shows an empty result only after success', async () => {
    server.use(
      http.get('/admin/realms/test-realm', () =>
        HttpResponse.json({ name: 'test-realm' }),
      ),
      http.get(path, () => HttpResponse.json({}, { status: 503 }), {
        once: true,
      }),
      http.get(path, () => HttpResponse.json([])),
    );
    render(<OrganizationListPage />, route);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load organizations.',
    );
    expect(
      screen.queryByText('No organizations configured.'),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText('No organizations configured.'),
    ).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps creation input on refusal and shows a success notice after navigation', async () => {
    let finishCreate!: () => void;
    const creating = new Promise<void>((resolve) => {
      finishCreate = resolve;
    });
    server.use(
      http.post(
        path,
        () =>
          HttpResponse.json(
            { message: 'Name already in use.' },
            { status: 409 },
          ),
        { once: true },
      ),
      http.post(path, async () => {
        await creating;
        return HttpResponse.json({ slug: 'tenant' });
      }),
    );
    render(
      <Routes>
        <Route
          path={`${route.routePattern}/new`}
          element={<OrganizationCreatePage />}
        />
        <Route
          path={`${route.routePattern}/tenant`}
          element={<h1>Tenant details</h1>}
        />
      </Routes>,
      { initialUrl: `${route.initialUrl}/new` },
    );
    const name = screen.getByLabelText('Name *');
    fireEvent.change(name, { target: { value: 'Tenant' } });
    fireEvent.change(screen.getByLabelText('Slug *'), {
      target: { value: 'tenant' },
    });
    const create = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(create);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Name already in use.',
    );
    expect(name).toHaveValue('Tenant');
    fireEvent.change(name, { target: { value: 'Tenant 2' } });
    fireEvent.click(create);
    expect(
      await screen.findByRole('button', { name: 'Creating...' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    finishCreate();
    expect(
      await screen.findByRole('heading', { name: 'Tenant details' }),
    ).toBeVisible();
    expect(await screen.findByText('Organization created.')).toBeVisible();
    expect(name).not.toBeInTheDocument();
  });
});
