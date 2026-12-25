import { describe, it, expect } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import FederationCreatePage from '../FederationCreatePage';
import FederationListPage from '../FederationListPage';

const path = '/admin/realms/test-realm/user-federation';
const route = {
  initialUrl: '/console/realms/test-realm/user-federation',
  routePattern: '/console/realms/:name/user-federation',
};

describe('Federation pages', () => {
  it('offers a retry after a failed list load and shows an empty result only after success', async () => {
    server.use(
      http.get(path, () => HttpResponse.json({}, { status: 503 }), {
        once: true,
      }),
      http.get(path, () => HttpResponse.json([])),
    );
    render(<FederationListPage />, route);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load federation providers.',
    );
    expect(
      screen.queryByText('No user federation providers configured.'),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText('No user federation providers configured.'),
    ).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps creation input on refusal and shows a success notice after navigation', async () => {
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
      http.post(path, () => HttpResponse.json({ id: 'provider' })),
    );
    render(
      <Routes>
        <Route
          path={`${route.routePattern}/create`}
          element={<FederationCreatePage />}
        />
        <Route
          path={`${route.routePattern}/provider`}
          element={<h1>Provider details</h1>}
        />
      </Routes>,
      { initialUrl: `${route.initialUrl}/create` },
    );
    const name = screen.getByLabelText('Name *');
    fireEvent.change(name, { target: { value: 'Tenant' } });
    fireEvent.change(screen.getByLabelText('Connection URL *'), {
      target: { value: 'ldaps://directory.example' },
    });
    fireEvent.change(screen.getByLabelText('Bind DN *'), {
      target: { value: 'cn=reader' },
    });
    fireEvent.change(screen.getByLabelText('Bind Credential *'), {
      target: { value: 'demo.bind' },
    });
    fireEvent.change(screen.getByLabelText('Users DN *'), {
      target: { value: 'ou=people' },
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
      await screen.findByRole('heading', { name: 'Provider details' }),
    ).toBeVisible();
    expect(
      await screen.findByText('Federation provider created.'),
    ).toBeVisible();
    expect(name).not.toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveTextContent('demo.bind');
  });
});
