import { afterEach, describe, it, expect } from 'vitest';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import SystemStatusPage from '../SystemStatusPage';

afterEach(() => resetI18nForTests());

describe('SystemStatusPage', () => {
  it("names the server's health indicators in the console language", async () => {
    server.use(
      http.get('/admin/system/usage', () =>
        HttpResponse.json({
          period: { complete: true, closed: true },
          tracking: { since: null },
          retention: { oldestMonth: null },
          totals: { users: 0, realms: 0, monthlyActiveUsers: 0 },
          realms: [],
        }),
      ),
      http.get('/health/ready', () =>
        HttpResponse.json({
          status: 'ok',
          info: {
            database: { status: 'up' },
            memory_heap: { status: 'up' },
            custom_check: { status: 'up' },
          },
        }),
      ),
    );
    await setLanguage('ar');
    render(<SystemStatusPage />);

    expect(await screen.findByText('قاعدة البيانات')).toBeInTheDocument();
    expect(screen.getByText('ذاكرة الكومة')).toBeInTheDocument();
    // An indicator the console does not know keeps its own name.
    expect(screen.getByText('custom check')).toBeInTheDocument();
  });
});

const usage = {
  period: { month: '2025-11', complete: true, closed: true, pruned: false },
  tracking: { since: '2024-10-01T00:00:00Z' },
  retention: { oldestMonth: '2025-01' },
  totals: { users: 99, realms: 1, monthlyActiveUsers: 37 },
  realms: [
    {
      id: 'r1',
      name: 'Acme',
      deleted: false,
      users: 99,
      monthlyActiveUsers: 33,
    },
    { id: 'r2', name: null, deleted: true, users: 0, monthlyActiveUsers: 4 },
  ],
};

it('loads a UTC month and distinguishes incomplete and pruned activity from zero usage', async () => {
  const seen: string[] = [];
  server.use(
    http.get('/admin/system/usage', ({ request }) => {
      const month = new URL(request.url).searchParams.get('month')!;
      seen.push(month);
      return HttpResponse.json({
        ...usage,
        period: {
          ...usage.period,
          month,
          complete: month !== '2024-11' && month !== '2024-10',
          pruned: month === '2024-10',
        },
      });
    }),
  );
  render(<SystemStatusPage />);
  await screen.findByText('37');
  expect(seen).toEqual([new Date().toISOString().slice(0, 7)]);
  expect(screen.getByRole('row', { name: /Acme/ })).toHaveTextContent('33');
  expect(screen.getByRole('row', { name: /deleted/ })).toHaveTextContent('r2');
  const selector = screen.getByLabelText('Month (UTC)');
  fireEvent.change(selector, { target: { value: '2024-11' } });
  await screen.findByText('At least 37');
  expect(screen.getByText('At least 33')).toBeInTheDocument();
  fireEvent.change(selector, { target: { value: '2024-10' } });
  expect(await screen.findAllByText('Unavailable')).toHaveLength(3);
  expect(screen.getByText(/under the retention policy/)).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Acme/ })).toHaveTextContent('99');
  fireEvent.change(selector, { target: { value: '2999-10' } });
  expect(
    screen.getByText(/current month or an earlier one/),
  ).toBeInTheDocument();
  expect(seen).toHaveLength(3);
});

it('retries usage independently and announces manual health refresh', async () => {
  const user = userEvent.setup();
  server.use(
    http.get('/admin/system/usage', () => HttpResponse.error(), { once: true }),
    http.get('/admin/system/usage', () =>
      HttpResponse.json({ ...usage, realms: [] }),
    ),
  );
  render(<SystemStatusPage />);
  await screen.findByText('All Systems Operational');
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No realms to show.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('System health refreshed.');
});
