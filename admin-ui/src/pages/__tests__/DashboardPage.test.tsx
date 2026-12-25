import { describe, it, expect } from 'vitest';
import {
  screen,
  waitFor,
  waitForElementToBeRemoved,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/mocks/server';
import { render } from '../../test/utils';
import DashboardPage from '../DashboardPage';
import { makeStats } from '../../test/mocks/data';

function renderDashboard() {
  return render(<DashboardPage />, { initialUrl: '/console' });
}

describe('DashboardPage', () => {
  it('renders the page heading', async () => {
    renderDashboard();
    expect(
      await screen.findByRole('heading', { name: /dashboard/i }),
    ).toBeInTheDocument();
  });

  it('shows realm count stat cards', async () => {
    renderDashboard();
    await screen.findByRole('heading', { name: /dashboard/i });
    // Default mock returns 2 realms
    expect(await screen.findByText('Total Realms')).toBeInTheDocument();
    expect(screen.getByText('Enabled Realms')).toBeInTheDocument();
    expect(screen.getByText('Disabled Realms')).toBeInTheDocument();
  });

  it('shows realm list', async () => {
    renderDashboard();
    // The mock handlers return "master" and "test-realm"
    expect(await screen.findByText('Master')).toBeInTheDocument();
    expect(screen.getByText('Test Realm')).toBeInTheDocument();
  });

  it('shows stats cards for the first realm', async () => {
    renderDashboard();
    expect(await screen.findByText('Active Users (24h)')).toBeInTheDocument();
    expect(screen.getByText('Active Users (7d)')).toBeInTheDocument();
    expect(screen.getByText('Active Users (30d)')).toBeInTheDocument();
    expect(screen.getByText('Login Successes (24h)')).toBeInTheDocument();
    expect(screen.getByText('Login Failures (24h)')).toBeInTheDocument();
    expect(screen.getByText('Active Sessions')).toBeInTheDocument();
  });

  it('displays stat values from the API', async () => {
    server.use(
      http.get('/admin/realms/:name/stats', () =>
        HttpResponse.json(
          makeStats({
            activeUsers24h: 7,
            activeUsers7d: 33,
            activeUsers30d: 120,
            loginSuccessCount: 99,
            loginFailureCount: 4,
            activeSessionCount: 17,
          }),
        ),
      ),
    );

    renderDashboard();
    await screen.findByText('Active Users (24h)');

    // Values are rendered as text nodes next to the labels
    expect(await screen.findByText('7')).toBeInTheDocument();
    expect(await screen.findByText('33')).toBeInTheDocument();
    expect(await screen.findByText('120')).toBeInTheDocument();
    expect(await screen.findByText('99')).toBeInTheDocument();
    expect(await screen.findByText('4')).toBeInTheDocument();
    expect(await screen.findByText('17')).toBeInTheDocument();
  });

  it('displays system health status', async () => {
    renderDashboard();
    expect(await screen.findByText('System')).toBeInTheDocument();
    expect(await screen.findByText('Healthy')).toBeInTheDocument();
  });

  it('shows degraded health when health check fails', async () => {
    server.use(
      http.get('/health/ready', () =>
        HttpResponse.json(
          { status: 'error', error: { database: { status: 'down' } } },
          { status: 503 },
        ),
      ),
    );

    renderDashboard();
    await screen.findByText('System');
    // Health status shows "Degraded" when status is not "ok"
    await waitFor(() => {
      expect(screen.queryByText('Healthy')).not.toBeInTheDocument();
    });
  });

  it('shows the recent events feed', async () => {
    renderDashboard();
    expect(await screen.findByText('Recent Events')).toBeInTheDocument();
    // From mock: LOGIN and LOGIN_ERROR events
    await waitFor(() => {
      expect(screen.getByText('LOGIN')).toBeInTheDocument();
      expect(screen.getByText('LOGIN_ERROR')).toBeInTheDocument();
    });
  });

  it('shows the correct auto-refresh interval for the events feed (matches the 60s refetchInterval)', async () => {
    renderDashboard();
    expect(
      await screen.findByText('Auto-refreshes every 60s'),
    ).toBeInTheDocument();
  });

  it('renders quick action buttons', async () => {
    renderDashboard();
    expect(await screen.findByText('Create User')).toBeInTheDocument();
    expect(screen.getByText('Create Client')).toBeInTheDocument();
    expect(screen.getByText('View Logs')).toBeInTheDocument();
  });

  it('shows loading state when realms are loading', async () => {
    // Delay the response
    server.use(
      http.get('/admin/realms', async () => {
        await new Promise((r) => setTimeout(r, 100));
        return HttpResponse.json([]);
      }),
    );
    renderDashboard();
    expect(screen.getByText(/loading/i)).toBeInTheDocument();
    // Let the delayed response land before the test ends. Without this the
    // request is still in flight when this file's jsdom environment is torn
    // down, and MSW's XHR interceptor then fires its callback against a global
    // that no longer has ProgressEvent — an unhandled rejection that fails the
    // whole run even though every test passed.
    await waitForElementToBeRemoved(() => screen.queryByText(/loading/i));
  });

  it('shows empty state when no realms exist', async () => {
    server.use(http.get('/admin/realms', () => HttpResponse.json([])));
    renderDashboard();
    expect(await screen.findByText(/no realms yet/i)).toBeInTheDocument();
    expect(screen.getByText(/create your first realm/i)).toBeInTheDocument();
  });

  it('does not show per-realm stats when there are no realms', async () => {
    server.use(http.get('/admin/realms', () => HttpResponse.json([])));
    renderDashboard();
    await screen.findByText(/no realms yet/i);
    expect(screen.queryByText('Active Users (24h)')).not.toBeInTheDocument();
  });
});

it('reports a realm request failure instead of claiming that no realms exist', async () => {
  const user = userEvent.setup();
  server.use(
    http.get('/admin/realms', () => HttpResponse.error(), { once: true }),
  );
  renderDashboard();
  await screen.findByText('Could not load realms.');
  expect(screen.queryByText(/no realms yet/i)).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Test Realm')).toBeInTheDocument();
});

it('keeps the other event source visible and marks unavailable security panels', async () => {
  server.use(
    http.get('/admin/realms/:name/admin-events', () => HttpResponse.error()),
    http.get('/admin/realms/:name/stats/failed-login-heatmap', () =>
      HttpResponse.error(),
    ),
    http.get('/admin/realms/:name/brute-force/locked-users', () =>
      HttpResponse.error(),
    ),
    http.get('/admin/realms/:name/brute-force/blocked-ips', () =>
      HttpResponse.error(),
    ),
  );
  renderDashboard();
  expect(await screen.findByText('LOGIN')).toBeInTheDocument();
  await screen.findByText('Could not load admin events.');
  await screen.findByText('Could not load locked accounts.');
  await screen.findByText('Could not load failed login counts.');
  await screen.findByText('Could not load blocked IP addresses.');
  expect(
    screen.queryByText(/No IP addresses are currently blocked/),
  ).not.toBeInTheDocument();
});
