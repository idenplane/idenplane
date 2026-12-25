import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeLoginEvent } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import AdminEventsPage from '../AdminEventsPage';
import LoginEventsPage from '../LoginEventsPage';

const base = '/admin/realms/acme';
function open(login = true) {
  const path = login ? 'events' : 'admin-events';
  return render(login ? <LoginEventsPage /> : <AdminEventsPage />, {
    initialUrl: '/console/realms/acme/' + path,
    routePattern: '/console/realms/:name/' + path,
  });
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function captureDownload() {
  const create = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:events');
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  return { create, revoke, click };
}

afterEach(() => vi.restoreAllMocks());

it('filters the login list by user, client, type and whole UTC days and downloads the matching CSV once', async () => {
  const { create, revoke, click } = captureDownload();
  const user = userEvent.setup();
  let query: URLSearchParams | undefined;
  let exported: URLSearchParams | undefined;
  let calls = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  server.use(
    http.get(base + '/events', ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.has('dateTo')) query = params;
      return HttpResponse.json([]);
    }),
    http.get(base + '/events/login/export', async ({ request }) => {
      calls++;
      exported = new URL(request.url).searchParams;
      await pending;
      return HttpResponse.text('id,type\n1,REGISTER\n', {
        headers: { 'Content-Type': 'text/csv' },
      });
    }),
  );
  open();
  await user.selectOptions(screen.getByLabelText('Event Type'), 'REGISTER');
  change('User ID', 'u1');
  change('Client ID', 'app');
  change('From date (UTC)', '2026-11-01');
  change('Through date (UTC)', '2026-11-02');
  const dates = {
    dateFrom: '2026-11-01T00:00:00.000Z',
    dateTo: '2026-11-02T23:59:59.999Z',
  };
  await waitFor(() =>
    expect(Object.fromEntries(query!)).toEqual({
      ...dates,
      userId: 'u1',
      clientId: 'app',
      type: 'REGISTER',
      first: '0',
      max: '101',
    }),
  );
  await user.click(screen.getByText('Export events'));
  await user.selectOptions(screen.getByLabelText('File format'), 'csv');
  change('IP Address', '203.0.113.7');
  change('Records to skip', '1000');
  change('Record limit (1–10,000)', '12');
  const button = screen.getByRole('button', { name: 'Download events' });
  await user.click(button);
  fireEvent.submit(button.closest('form')!);
  await waitFor(() => expect(calls).toBe(1));
  expect(button).toBeDisabled();
  finish();
  expect(
    await screen.findByText('Event download started.'),
  ).toBeInTheDocument();
  expect(Object.fromEntries(exported!)).toEqual({
    ...dates,
    first: '1000',
    max: '12',
    format: 'csv',
    eventType: 'REGISTER',
    userId: 'u1',
    clientId: 'app',
    ipAddress: '203.0.113.7',
  });
  expect(create.mock.calls[0][0]).toMatchObject({
    type: 'text/csv;charset=utf-8',
  });
  expect(click.mock.instances[0]).toMatchObject({
    download: 'login-events-acme.csv',
  });
  expect(revoke).toHaveBeenCalledWith('blob:events');
  await user.click(screen.getByRole('button', { name: 'Clear Filters' }));
  expect(screen.getByLabelText('User ID')).toHaveValue('');
  expect(screen.getByLabelText('IP Address')).toHaveValue('');
  expect(screen.getByLabelText('Through date (UTC)')).toHaveValue('');
});

it('resets pagination on a new filter and rejects inverted date ranges before fetching or exporting', async () => {
  const user = userEvent.setup();
  const queries: URLSearchParams[] = [];
  server.use(
    http.get(base + '/events', ({ request }) => {
      const q = new URL(request.url).searchParams;
      queries.push(q);
      return HttpResponse.json(
        q.get('first') === '0' && !q.has('dateFrom')
          ? Array.from({ length: 101 }, (_, i) =>
              makeLoginEvent({ id: String(i) }),
            )
          : [],
      );
    }),
  );
  open();
  await user.click(await screen.findByRole('button', { name: 'Next' }));
  await waitFor(() => expect(queries.at(-1)?.get('first')).toBe('100'));
  change('From date (UTC)', '2026-11-03');
  await waitFor(() => expect(queries.at(-1)?.get('first')).toBe('0'));
  change('Through date (UTC)', '2026-11-02');
  expect(screen.getByText(/end date must be/)).toBeInTheDocument();
  await user.click(screen.getByText('Export events'));
  expect(
    screen.getByRole('button', { name: 'Download events' }),
  ).toBeDisabled();
  expect(queries.some((q) => q.has('dateTo'))).toBe(false);
});

it('applies admin dates, prevents a broader resource export and preserves the error reason before retrying JSON', async () => {
  const user = userEvent.setup();
  const { click, create } = captureDownload();
  let list: URLSearchParams | undefined;
  let exported: URLSearchParams | undefined;
  const json = '[{"id":"a","details":{"large":9007199254740993}}]';
  let fail = true;
  server.use(
    http.get(base + '/admin-events', ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.has('dateTo')) list = params;
      return HttpResponse.json([]);
    }),
    http.get(base + '/events/admin/export', ({ request }) => {
      exported = new URL(request.url).searchParams;
      return fail
        ? HttpResponse.json(
            { message: 'Select a shorter interval' },
            { status: 400 },
          )
        : HttpResponse.text(json, {
            headers: { 'Content-Type': 'application/json' },
          });
    }),
  );
  open(false);
  await user.selectOptions(screen.getByLabelText('Operation'), 'UPDATE');
  await user.selectOptions(
    screen.getByLabelText('Resource'),
    'SERVICE_ACCOUNT',
  );
  change('From date (UTC)', '2026-11-01');
  change('Through date (UTC)', '2026-11-01');
  const dates = {
    dateFrom: '2026-11-01T00:00:00.000Z',
    dateTo: '2026-11-01T23:59:59.999Z',
  };
  await waitFor(() =>
    expect(Object.fromEntries(list!)).toMatchObject({
      ...dates,
      operationType: 'UPDATE',
      resourceType: 'SERVICE_ACCOUNT',
    }),
  );
  await user.click(screen.getByText('Export events'));
  const button = screen.getByRole('button', { name: 'Download events' });
  expect(button).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Resource'), '');
  change('Admin User ID', 'admin1');
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Select a shorter interval',
  );
  expect(create).not.toHaveBeenCalled();
  fail = false;
  await user.click(button);
  await screen.findByText('Event download started.');
  expect(Object.fromEntries(exported!)).toEqual({
    ...dates,
    format: 'json',
    eventType: 'UPDATE',
    userId: 'admin1',
    first: '0',
    max: '1000',
  });
  expect(click.mock.instances[0]).toMatchObject({
    download: 'admin-events-acme.json',
  });
  expect(create.mock.calls[0][0]).toMatchObject({ type: 'application/json' });
  const blob = create.mock.calls[0][0] as Blob;
  expect(await blob.text()).toBe(json);
});

it('keeps the clear dialog open after refusal and refreshes both event views after confirmation', async () => {
  const user = userEvent.setup();
  let calls = 0;
  server.use(
    http.delete(base + '/events', () =>
      ++calls === 1
        ? HttpResponse.json({ message: 'Invalid code' }, { status: 400 })
        : new HttpResponse(null, { status: 204 }),
    ),
  );
  const { queryClient } = open();
  queryClient.setQueryData(['dashboardLoginEvents', 'acme'], []);
  await user.click(screen.getByRole('button', { name: 'Clear Events' }));
  const dialog = within(screen.getByRole('alertdialog'));
  expect(calls).toBe(0);
  await user.click(dialog.getByRole('button', { name: 'Confirm' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Invalid code');
  await user.click(dialog.getByRole('button', { name: 'Confirm' }));
  await screen.findByText('Login events cleared.');
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(
    queryClient.getQueryState(['dashboardLoginEvents', 'acme'])?.isInvalidated,
  ).toBe(true);
});

it('offers retry after a failed read and reports verification failures separately', async () => {
  const user = userEvent.setup();
  server.use(
    http.get(base + '/admin-events', () => HttpResponse.error(), {
      once: true,
    }),
    http.get(base + '/admin-events/verify', () =>
      HttpResponse.json({ message: 'Verification suspended' }, { status: 409 }),
    ),
  );
  open(false);
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  await screen.findByRole('table');
  await user.click(screen.getByRole('button', { name: 'Verify integrity' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Verification suspended',
  );
});

it('keeps rejected export settings and focuses the invalid field', async () => {
  const user = userEvent.setup();
  server.use(
    http.get(base + '/events/login/export', () =>
      HttpResponse.json({ message: ['max must be smaller'] }, { status: 400 }),
    ),
  );
  open();
  await user.click(screen.getByText('Export events'));
  change('Record limit (1–10,000)', '37');
  await user.click(screen.getByRole('button', { name: 'Download events' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'max must be smaller',
  );
  expect(screen.getByLabelText('Record limit (1–10,000)')).toHaveValue(37);
  expect(screen.getByLabelText('Record limit (1–10,000)')).toHaveFocus();
});
