import { expect, it, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeUpgradeAuditEntry } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import MigrationHistoryPage from '../MigrationHistoryPage';

it('labels rollback outcomes and counts only the visible page alongside the overall total', async () => {
  server.use(
    http.get('/admin/upgrade/audit', () =>
      HttpResponse.json({
        entries: [
          makeUpgradeAuditEntry({ id: 'a', status: 'ROLLBACK_COMPLETED' }),
          makeUpgradeAuditEntry({ id: 'b', status: 'ROLLBACK_FAILED' }),
          makeUpgradeAuditEntry({ id: 'c', status: 'FAILED' }),
        ],
        total: 43,
      }),
    ),
  );
  render(<MigrationHistoryPage />);
  expect(await screen.findByText('Rollback completed')).toBeVisible();
  expect(screen.getByText('Rollback failed')).toBeVisible();
  expect(
    screen.getByText('Total Migrations').nextElementSibling,
  ).toHaveTextContent('43');
  expect(
    screen.getByText('Successful on this page').nextElementSibling,
  ).toHaveTextContent('1');
  expect(
    screen.getByText('Failed on this page').nextElementSibling,
  ).toHaveTextContent('2');
});

it('requests offsets beyond the first 100 and retries the same page without slicing the response twice', async () => {
  const requests: string[] = [];
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  server.use(
    http.get('/admin/upgrade/audit', ({ request }) => {
      const params = new URL(request.url).searchParams;
      const first = Number(params.get('first'));
      requests.push(params.get('first') + '/' + params.get('max'));
      if (requests.length === 2) return HttpResponse.json({}, { status: 500 });
      return HttpResponse.json({
        entries: [makeUpgradeAuditEntry({ toVersion: '2.3.' + first })],
        total: 101,
      });
    }),
  );
  render(<MigrationHistoryPage />);
  for (let offset = 0; offset <= 100; offset += 10) {
    if (offset === 10)
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText('2.3.' + offset, {}, { timeout: 4000 }),
    ).toBeVisible();
    const next = screen.getByRole('button', { name: 'Next' });
    if (offset === 100) expect(next).toBeDisabled();
    else fireEvent.click(next);
  }
  expect(requests).toEqual([
    '0/10',
    '10/10',
    '10/10',
    '20/10',
    '30/10',
    '40/10',
    '50/10',
    '60/10',
    '70/10',
    '80/10',
    '90/10',
    '100/10',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
  expect(await screen.findByText('2.3.90')).toBeVisible();
  scroll.mockRestore();
});

it('returns to the last available page when history shrinks', async () => {
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const offsets: number[] = [];
  server.use(
    http.get('/admin/upgrade/audit', ({ request }) => {
      const first = Number(new URL(request.url).searchParams.get('first'));
      offsets.push(first);
      return HttpResponse.json({
        entries:
          first === 0
            ? [
                makeUpgradeAuditEntry({
                  toVersion: offsets.length === 1 ? '1.6.1' : '1.7.0',
                }),
              ]
            : [],
        total: offsets.length === 1 ? 11 : 1,
      });
    }),
  );
  render(<MigrationHistoryPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
  expect(await screen.findByText('1.7.0')).toBeVisible();
  expect(offsets).toEqual([0, 10, 0]);
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  scroll.mockRestore();
});
