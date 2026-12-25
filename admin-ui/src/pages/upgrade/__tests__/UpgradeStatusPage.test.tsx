import { expect, it } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import UpgradeStatusPage from '../UpgradeStatusPage';

it('loads check results independently and retries a failed health check', async () => {
  server.use(
    http.get(
      '/admin/upgrade/health',
      () => HttpResponse.json({}, { status: 500 }),
      { once: true },
    ),
  );
  render(<UpgradeStatusPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Run Checks' }));
  expect(await screen.findByText('No pending migrations')).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Healthy')).toBeVisible();
  expect(screen.getByText('No pending migrations')).toBeVisible();
});

it('announces a completed restore only after confirmation', async () => {
  render(<UpgradeStatusPage />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Initiate Rollback' }),
  );
  expect(screen.queryByText('Database restored.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Rollback' }));
  expect(await screen.findByText('Database restored.')).toBeVisible();
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('confirms the displayed backup and distinguishes a refused restore from a successful response', async () => {
  let body: unknown;
  server.use(
    http.get('/admin/upgrade/rollback/capability', () =>
      HttpResponse.json({
        canRollback: true,
        lastSuccessfulUpgrade: {
          id: 'upgrade-1',
          fromVersion: '1.1.0',
          toVersion: '1.2.0',
          completedAt: '2026-01-01',
        },
      }),
    ),
    http.post('/admin/upgrade/rollback', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        success: false,
        error: 'Restore unavailable',
      });
    }),
  );
  render(<UpgradeStatusPage />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Initiate Rollback' }),
  );
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent(/1.1.0.*discards/);
  expect(body).toBeUndefined();
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Confirm Rollback' }),
  );
  expect(await screen.findByText('Restore unavailable')).toBeVisible();
  expect(body).toEqual({ upgradeId: 'upgrade-1', confirm: 'ROLLBACK' });
  expect(screen.queryByText('Database restored.')).toBeNull();
});
