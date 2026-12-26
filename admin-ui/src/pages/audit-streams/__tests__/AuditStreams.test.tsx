import { expect, it } from 'vitest';
import { Route, Routes } from 'react-router';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { mockMe, SignedIn } from '../../../test/signedIn';
import AuditStreamsPage from '../AuditStreamsPage';
import AuditStreamPage from '../AuditStreamPage';

const api = '/admin/realms/acme/audit-streams';
const path = '/console/realms/:name/audit-streams';
const collector = {
  id: 's1',
  name: 'Collector',
  streamType: 'http',
  enabled: true,
  url: 'https://logs.example.org/events',
  httpHeaders: { Authorization: '••••••', 'X-Tenant': '••••••' },
  createdAt: '2026-11-01T01:00:00Z',
  updatedAt: '2026-11-02T01:00:00Z',
};

function open(suffix = '') {
  return render(
    <Routes>
      <Route path={path} element={<AuditStreamsPage />} />
      <Route path={path + '/new'} element={<AuditStreamPage />} />
      <Route path={path + '/:id'} element={<AuditStreamPage />} />
    </Routes>,
    { initialUrl: '/console/realms/acme/audit-streams' + suffix },
  );
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it('retries the list, opens a stream and never puts header values into the DOM, query data or a name-only edit', async () => {
  const user = userEvent.setup();
  const row = {
    ...collector,
    httpHeaders: { Authorization: 'do-not-display' },
  };
  let body: unknown;
  server.use(
    http.get(api, () => HttpResponse.error(), { once: true }),
    http.get(api, () => HttpResponse.json([row])),
    http.get(api + '/s1', () => HttpResponse.json(row)),
    http.put(api + '/s1', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(row);
    }),
  );
  const { queryClient } = open();
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  await user.click(await screen.findByRole('link', { name: 'Collector' }));
  expect(await screen.findByLabelText('Header name')).toHaveValue(
    'Authorization',
  );
  expect(screen.getByLabelText('Replacement value')).toHaveValue('');
  expect(screen.getByLabelText('Destination type')).toBeDisabled();
  expect(document.body.innerHTML).not.toContain('do-not-display');
  expect(
    JSON.stringify(queryClient.getQueriesData({ queryKey: ['audit-streams'] })),
  ).not.toContain('do-not-display');
  change('Name', 'Updated');
  await user.click(screen.getByRole('button', { name: 'Save Changes' }));
  await screen.findByText('Audit stream updated.');
  expect(body).toEqual({ name: 'Updated', enabled: true });
});

it('creates an HTTP stream once on duplicate submit, then navigates with a static success notice', async () => {
  const user = userEvent.setup();
  const bodies: unknown[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  server.use(
    http.get(api, () => HttpResponse.json(bodies.length ? [collector] : [])),
    http.post(api, async ({ request }) => {
      bodies.push(await request.json());
      await pending;
      return HttpResponse.json(collector, { status: 201 });
    }),
  );
  open();
  await screen.findByText('No audit streams configured.');
  await user.click(screen.getByRole('link', { name: 'Create audit stream' }));
  change('Name', 'Collector');
  change('Destination URL', collector.url);
  await user.click(screen.getByRole('button', { name: 'Add header' }));
  change('Header name', 'Authorization');
  change('Header value', 'only-in-request');
  const create = screen.getByRole('button', { name: 'Create' });
  fireEvent.submit(create.closest('form')!);
  fireEvent.submit(create.closest('form')!);
  await waitFor(() => expect(create).toBeDisabled());
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({
    name: 'Collector',
    enabled: true,
    streamType: 'http',
    url: collector.url,
    httpHeaders: { Authorization: 'only-in-request' },
  });
  finish();
  await screen.findByRole('link', { name: 'Collector' });
  await screen.findByText('Audit stream created.');
  expect(document.body.innerHTML).not.toContain('only-in-request');
});

it('keeps other headers using the server marker and confirms replacement', async () => {
  const user = userEvent.setup();
  let body: unknown;
  server.use(
    http.get(api, () => HttpResponse.json([])),
    http.get(api + '/s1', () => HttpResponse.json(collector)),
    http.put(api + '/s1', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(collector);
    }),
  );
  open('/s1');
  const values = await screen.findAllByLabelText('Replacement value');
  fireEvent.change(values[0], { target: { value: 'new-value' } });
  await user.click(screen.getByRole('button', { name: 'Save Changes' }));
  expect(body).toBeUndefined();
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Confirm',
    }),
  );
  await screen.findByText('Audit stream updated.');
  expect(body).toEqual({
    name: 'Collector',
    enabled: true,
    httpHeaders: { Authorization: 'new-value', 'X-Tenant': '••••••' },
  });
  expect(document.body.innerHTML).not.toContain('new-value');
});

it('requires removal or replacement before changing a URL and can remove all headers', async () => {
  const user = userEvent.setup();
  let body: unknown;
  server.use(
    http.get(api, () => HttpResponse.json([])),
    http.get(api + '/s1', () => HttpResponse.json(collector)),
    http.put(api + '/s1', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(collector);
    }),
  );
  open('/s1');
  await screen.findByDisplayValue('Collector');
  change('Destination URL', 'https://new.example.org/events');
  await user.click(screen.getByRole('button', { name: 'Save Changes' }));
  expect(screen.getAllByText(/Replace or remove this header/)).toHaveLength(2);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  for (const button of screen.getAllByRole('button', { name: 'Remove' }))
    await user.click(button);
  await user.click(screen.getByRole('button', { name: 'Save Changes' }));
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
  await screen.findByText('Audit stream updated.');
  expect(body).toMatchObject({
    url: 'https://new.example.org/events',
    httpHeaders: {},
  });
});

it('submits syslog numbers, protocol and enabled state, and focuses the invalid field without losing edits', async () => {
  const user = userEvent.setup();
  let body: unknown;
  server.use(
    http.post(api, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(
        { message: ['syslogHost must be a public host'] },
        { status: 400 },
      );
    }),
  );
  open('/new');
  change('Name', 'Log archive');
  await user.selectOptions(screen.getByLabelText('Destination type'), 'syslog');
  change('Syslog host', 'logs.example.org');
  change('Port', '1514');
  change('Facility (0–23)', '0');
  await user.selectOptions(screen.getByLabelText('Protocol'), 'tcp');
  await user.click(screen.getByLabelText('Enabled'));
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'syslogHost must be a public host',
  );
  expect(screen.getByLabelText('Syslog host')).toHaveFocus();
  expect(screen.getByLabelText('Name')).toHaveValue('Log archive');
  expect(body).toEqual({
    name: 'Log archive',
    enabled: false,
    streamType: 'syslog',
    syslogHost: 'logs.example.org',
    syslogPort: 1514,
    syslogFacility: 0,
    syslogProtocol: 'tcp',
  });
});

it('confirms deletion, keeps a refusal in the dialog and returns to the refreshed list on success', async () => {
  const user = userEvent.setup();
  let requests = 0;
  server.use(
    http.get(api, () => HttpResponse.json([])),
    http.get(api + '/s1', () => HttpResponse.json(collector)),
    http.delete(api + '/s1', () =>
      ++requests === 1
        ? HttpResponse.json({ message: 'Invalid code' }, { status: 400 })
        : new HttpResponse(null, { status: 204 }),
    ),
  );
  open('/s1');
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  const dialog = within(screen.getByRole('alertdialog'));
  expect(requests).toBe(0);
  await user.click(dialog.getByRole('button', { name: 'Confirm' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Invalid code');
  await user.click(dialog.getByRole('button', { name: 'Confirm' }));
  await screen.findByText('Audit stream deleted.');
  expect(
    await screen.findByText('No audit streams configured.'),
  ).toBeInTheDocument();
});

it('distinguishes a removed stream from a load failure', async () => {
  server.use(
    http.get(api + '/s1', () => new HttpResponse(null, { status: 404 })),
  );
  open('/s1');
  await screen.findByText('Audit stream not found.');
  expect(
    screen.queryByRole('button', { name: 'Save Changes' }),
  ).not.toBeInTheDocument();
});

it('permits inspection without write controls for a view-only admin', async () => {
  mockMe({});
  server.use(http.get(api + '/s1', () => HttpResponse.json(collector)));
  render(
    <SignedIn>
      <AuditStreamPage />
    </SignedIn>,
    {
      initialUrl: '/console/realms/acme/audit-streams/s1',
      routePattern: path + '/:id',
    },
  );
  await screen.findByText('Your role can only view audit streams.');
  expect(screen.getByDisplayValue('Collector')).toBeDisabled();
  expect(
    screen.queryByRole('button', { name: 'Delete' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Save Changes' }),
  ).not.toBeInTheDocument();
});

it('rejects duplicate header names and does not echo submitted header values in failure announcements', async () => {
  const user = userEvent.setup();
  let calls = 0;
  server.use(
    http.post(api, () => {
      calls++;
      return HttpResponse.json(
        { message: 'Rejected private-value' },
        { status: 400 },
      );
    }),
  );
  open('/new');
  change('Name', 'Collector');
  change('Destination URL', collector.url);
  for (const [i, name] of ['X-Test', 'x-test'].entries()) {
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    fireEvent.change(screen.getAllByLabelText('Header name')[i], {
      target: { value: name },
    });
    fireEvent.change(screen.getAllByLabelText('Header value')[i], {
      target: { value: 'private-value' },
    });
  }
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(calls).toBe(0);
  expect(
    screen.getAllByText('Enter a valid, unique header name.'),
  ).toHaveLength(2);
  await user.click(screen.getAllByRole('button', { name: 'Remove' })[1]);
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('alert')).not.toHaveTextContent(
    'private-value',
  );
  expect(calls).toBe(1);
  expect(screen.getByLabelText('Header value')).toHaveValue('private-value');
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  expect(document.body.innerHTML).not.toContain('private-value');
});
