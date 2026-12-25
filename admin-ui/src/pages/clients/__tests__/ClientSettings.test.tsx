import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { makeClient } from '../../../test/mocks/data';
import ClientCreatePage from '../ClientCreatePage';
import ClientDetailPage from '../ClientDetailPage';

const endpoint = '/admin/realms/demo/clients';
const path = endpoint + '/reports';
const client = makeClient({ id: 'reports', clientId: 'reports' });
function detail() {
  return render(<ClientDetailPage />, {
    initialUrl: '/console/realms/demo/clients/reports',
    routePattern: '/console/realms/:name/clients/:id',
  });
}
beforeEach(() => {
  server.use(
    http.get(path, () => HttpResponse.json(client)),
    http.get('/admin/realms/demo/client-scopes', () => HttpResponse.json([])),
    http.get(path + '/default-client-scopes', () => HttpResponse.json([])),
    http.get(path + '/optional-client-scopes', () => HttpResponse.json([])),
  );
});

it('validates both redirect lists on create and saves an explicit zero duration', async () => {
  let body: unknown;
  server.use(
    http.post(endpoint, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ ...client, clientSecret: 'once.only' });
    }),
  );
  render(<ClientCreatePage />, {
    initialUrl: '/console/realms/demo/clients/new',
    routePattern: '/console/realms/:name/clients/new',
  });
  const submit = screen.getByRole('button', { name: 'Create Client' });
  fireEvent.change(screen.getByLabelText('Client ID'), {
    target: { value: 'reports' },
  });
  const logout = screen.getByLabelText(/Post-logout redirect URIs/);
  fireEvent.change(logout, {
    target: { value: 'https://example.com/*\nhttps://example.com/#fragment' },
  });
  expect(submit).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent(/match exactly/);
  expect(screen.getByRole('alert')).toHaveTextContent(/fragment/);
  fireEvent.change(logout, {
    target: { value: ' https://example.com/out \n\nhttps://example.com/done' },
  });
  fireEvent.change(screen.getByLabelText('Required ACR'), {
    target: { value: 'urn:idenplane:acr:mfa' },
  });
  const duration = screen.getByLabelText(/Step-up cache/);
  expect(duration).toHaveValue(900);
  for (const value of ['', '-1', '3.5', '2147483648']) {
    fireEvent.change(duration, { target: { value } });
    expect(duration).toBeInvalid();
    fireEvent.click(submit);
  }
  expect(body).toBeUndefined();
  fireEvent.change(duration, { target: { value: '0' } });
  fireEvent.click(submit);
  expect(await screen.findByText('once.only')).toBeVisible();
  expect(screen.getByRole('status')).not.toHaveTextContent('once.only');
  expect(body).toMatchObject({
    requiredAcr: 'urn:idenplane:acr:mfa',
    stepUpCacheDuration: 0,
    postLogoutRedirectUris: [
      'https://example.com/out',
      'https://example.com/done',
    ],
  });
});

it('keeps the draft during a failed refresh and hides it if the client is removed', async () => {
  let status = 200;
  server.use(http.get(path, () => HttpResponse.json(client, { status })));
  const { queryClient } = detail();
  const duration = await screen.findByLabelText(/Step-up cache/);
  fireEvent.change(duration, { target: { value: '42' } });
  status = 500;
  await queryClient.invalidateQueries({
    queryKey: ['client', 'demo', 'reports'],
  });
  expect(
    await screen.findByRole('button', { name: 'Try again' }),
  ).toBeVisible();
  expect(duration).toHaveValue(42);
  status = 404;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() =>
    expect(screen.queryByLabelText(/Step-up cache/)).toBeNull(),
  );
  expect(screen.getByRole('alert')).toHaveTextContent(/client not found/i);
});

it('announces a public client creation after returning to the list', async () => {
  server.use(
    http.post(endpoint, () =>
      HttpResponse.json({
        ...client,
        clientType: 'PUBLIC',
        clientSecret: null,
      }),
    ),
  );
  render(
    <Routes>
      <Route
        path="/console/realms/:name/clients/new"
        element={<ClientCreatePage />}
      />
      <Route
        path="/console/realms/:name/clients"
        element={<div>Client list</div>}
      />
    </Routes>,
    { initialUrl: '/console/realms/demo/clients/new' },
  );
  fireEvent.change(screen.getByLabelText('Client ID'), {
    target: { value: 'reports' },
  });
  fireEvent.change(screen.getByLabelText('Client Type'), {
    target: { value: 'PUBLIC' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create Client' }));
  expect(await screen.findByText('Client list')).toBeVisible();
  expect(await screen.findByText('Client Created Successfully')).toBeVisible();
});

it('keeps a rejected scope assignment selected and focuses the picker', async () => {
  const scope = { id: 'scope-1', name: 'reports:read' };
  server.use(
    http.get('/admin/realms/demo/client-scopes', () =>
      HttpResponse.json([scope]),
    ),
    http.post(path + '/optional-client-scopes', () =>
      HttpResponse.json(
        { message: 'clientScopeId is unavailable' },
        { status: 400 },
      ),
    ),
  );
  detail();
  const picker = await screen.findByLabelText('Add Optional Scope');
  fireEvent.change(picker, { target: { value: scope.id } });
  fireEvent.click(
    within(picker.parentElement!.parentElement!).getByRole('button', {
      name: 'Assign',
    }),
  );
  expect(await screen.findByText('clientScopeId is unavailable')).toBeVisible();
  expect(picker).toHaveFocus();
  expect(picker).toHaveValue(scope.id);
  expect(picker).toHaveAccessibleDescription('clientScopeId is unavailable');
});

it('loads legacy settings and clears them without enabling new wildcards', async () => {
  let body: unknown;
  server.use(
    http.get(path, () =>
      HttpResponse.json({
        ...client,
        allowInsecureWildcardRedirectUris: true,
        postLogoutRedirectUris: ['https://example.com/*'],
        requiredAcr: 'urn:custom',
        stepUpCacheDuration: 0,
      }),
    ),
    http.put(path, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(client);
    }),
  );
  detail();
  const logout = await screen.findByLabelText(/Post-logout redirect URIs/);
  expect(logout).toHaveValue('https://example.com/*');
  const acr = screen.getByLabelText('Required ACR');
  expect(acr).toHaveValue('urn:custom');
  expect(screen.getByLabelText(/Step-up cache/)).toHaveValue(0);
  const save = screen.getByRole('button', { name: 'Save Changes' });
  expect(save).toBeEnabled();
  fireEvent.click(
    screen.getByLabelText('Allow insecure wildcard redirect URIs'),
  );
  expect(save).toBeDisabled();
  fireEvent.change(logout, { target: { value: '' } });
  fireEvent.change(acr, { target: { value: '' } });
  fireEvent.change(screen.getByLabelText(/Step-up cache/), {
    target: { value: '180' },
  });
  fireEvent.click(save);
  await screen.findByText('Client updated successfully.');
  expect(body).toMatchObject({
    postLogoutRedirectUris: [],
    requiredAcr: null,
    stepUpCacheDuration: 180,
    allowInsecureWildcardRedirectUris: false,
  });
});

it('preserves untouched legacy settings when another panel refreshes the client', async () => {
  let body: unknown;
  let requiredAcr = 'urn:legacy';
  server.use(
    http.get(path, () =>
      HttpResponse.json({
        ...client,
        requiredAcr,
        stepUpCacheDuration: -1,
        postLogoutRedirectUris: ['https://example.com/out'],
      }),
    ),
    http.put(path, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(client);
    }),
  );
  const { queryClient } = detail();
  const acr = await screen.findByLabelText('Required ACR');
  expect(acr).toHaveValue('urn:legacy');
  fireEvent.change(screen.getByLabelText('Home URL'), {
    target: { value: 'https://app.example.com' },
  });
  requiredAcr = 'urn:idenplane:acr:webauthn';
  await queryClient.invalidateQueries({
    queryKey: ['client', 'demo', 'reports'],
  });
  await waitFor(() => expect(acr).toHaveValue(requiredAcr));
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  await screen.findByText('Client updated successfully.');
  expect(body).toMatchObject({ baseUrl: 'https://app.example.com' });
  expect(body).not.toHaveProperty('requiredAcr');
  expect(body).not.toHaveProperty('stepUpCacheDuration');
  expect(body).not.toHaveProperty('postLogoutRedirectUris');
});

it('keeps input and focuses the invalid field after duplicate form submits', async () => {
  let calls = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  server.use(
    http.put(path, async () => {
      calls++;
      await pending;
      return HttpResponse.json(
        { message: 'stepUpCacheDuration must be an integer' },
        { status: 400 },
      );
    }),
  );
  detail();
  const duration = await screen.findByLabelText(/Step-up cache/);
  fireEvent.change(duration, { target: { value: '55' } });
  const save = screen.getByRole('button', { name: 'Save Changes' });
  fireEvent.submit(save.closest('form')!);
  fireEvent.submit(save.closest('form')!);
  try {
    await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'));
  } finally {
    finish();
  }
  await screen.findByText('stepUpCacheDuration must be an integer');
  expect(calls).toBe(1);
  expect(duration).toHaveValue(55);
  expect(duration).toHaveFocus();
});

it('confirms secret replacement and keeps the value out of announcements even if clipboard access fails', async () => {
  const user = userEvent.setup();
  const copy = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockRejectedValueOnce(new Error('denied'));
  let calls = 0;
  server.use(
    http.post(path + '/regenerate-secret', () => {
      calls++;
      return HttpResponse.json({ clientSecret: 'one.time.value' });
    }),
  );
  detail();
  await user.click(
    await screen.findByRole('button', { name: 'Regenerate Secret' }),
  );
  expect(calls).toBe(0);
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Confirm',
    }),
  );
  expect(await screen.findByText('one.time.value')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Copy' }));
  await screen.findByText(/Could not copy/);
  for (const live of document.querySelectorAll(
    '[role="status"],[role="alert"],[aria-live]',
  )) {
    expect(live).not.toHaveTextContent('one.time.value');
  }
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText('one.time.value')).toBeNull();
  expect(calls).toBe(1);
  copy.mockRestore();
});

it.each(['default', 'optional'])(
  'assigns and confirms removal of a %s scope by scope ID',
  async (type) => {
    let assigned = false;
    const scope = { id: 'scope-1', name: 'reports:read' };
    const url = path + '/' + type + '-client-scopes';
    server.use(
      http.get('/admin/realms/demo/client-scopes', () =>
        HttpResponse.json([scope]),
      ),
      http.get(url, () =>
        HttpResponse.json(
          assigned ? [{ id: 'map-1', clientScope: scope }] : [],
        ),
      ),
      http.post(url, async ({ request }) => {
        assigned =
          ((await request.json()) as { clientScopeId: string })
            .clientScopeId === scope.id;
        return new HttpResponse(null, { status: 204 });
      }),
      http.delete(url + '/' + scope.id, () => {
        assigned = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    detail();
    const field = await screen.findByLabelText(
      new RegExp('add ' + type + ' scope', 'i'),
    );
    fireEvent.change(field, { target: { value: scope.id } });
    fireEvent.click(
      within(field.parentElement!.parentElement!).getByRole('button', {
        name: 'Assign',
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove scope reports:read' }),
    );
    expect(assigned).toBe(true);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm',
      }),
    );
    expect(await screen.findByText('Client scope removed.')).toBeVisible();
    expect(assigned).toBe(false);
  },
);
