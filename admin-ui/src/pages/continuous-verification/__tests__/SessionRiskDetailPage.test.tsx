import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import SessionRiskDetailPage from '../SessionRiskDetailPage';
import ContinuousRiskDashboard from '../ContinuousRiskDashboard';

it('shows the newest telemetry and actual triggered signals in session history', async () => {
  const now = '2026-12-01T12:00:00Z';
  const base = '/admin/realms/acme';
  server.use(
    http.get(`${base}/session-risk/session-1`, () =>
      HttpResponse.json({
        profile: {
          sessionId: 'session-1',
          userId: 'user-1',
          updatedAt: now,
          lastEvaluatedAt: now,
          riskScore: 30,
          riskLevel: 'MEDIUM',
          trustScore: 70,
          behavioralSignals: { scrollSpeedAvg: 0.25 },
        },
        recentEvents: [
          {
            id: 'e',
            evaluatedAt: now,
            riskScoreBefore: 0,
            riskScoreAfter: 30,
            signals: [{ name: 'impossible_travel', triggered: true }],
            action: 'NOTIFY',
          },
        ],
      }),
    ),
    http.get(`${base}/continuous-verification/device-posture/session-1`, () =>
      HttpResponse.json([
        {
          osType: 'LatestOS',
          reportedAt: now,
          jailbroken: true,
          complianceStatus: 'NON_COMPLIANT',
        },
        { osType: 'OldOS' },
      ]),
    ),
    http.get(`${base}/continuous-verification/network-context/session-1`, () =>
      HttpResponse.json([
        {
          ipAddress: '192.0.2.1',
          geoCity: 'Cairo',
          capturedAt: now,
          isTor: true,
          asn: 'AS123',
          isDatacenter: true,
        },
        { ipAddress: '192.0.2.2', geoCity: 'Paris' },
      ]),
    ),
  );
  render(<SessionRiskDetailPage />, {
    initialUrl: '/console/realms/acme/risk-sessions/session-1',
    routePattern: '/console/realms/:name/risk-sessions/:sessionId',
  });
  expect(await screen.findByText(/LatestOS/)).toBeInTheDocument();
  expect(await screen.findByText('Cairo')).toBeInTheDocument();
  expect(screen.queryByText(/OldOS|Paris/)).not.toBeInTheDocument();
  expect(screen.getByText('Detected')).toBeInTheDocument();
  expect(screen.getByText('Tor')).toBeInTheDocument();
  expect(screen.getByText('AS123')).toBeInTheDocument();
  expect(screen.getByText('Datacenter')).toBeInTheDocument();
  expect(screen.getByText(/scrollSpeedAvg/)).toBeInTheDocument();
  expect(screen.getByText('Impossible Travel')).toBeInTheDocument();
  expect(screen.getByText('Record alert')).toBeInTheDocument();
});

it('warns before enforcing, surfaces a failure and refreshes telemetry on retry', async () => {
  const now = '2026-12-01T12:00:00Z';
  const base = '/admin/realms/acme';
  let attempts = 0;
  server.use(
    http.get(`${base}/session-risk/session-1`, () =>
      HttpResponse.json({
        profile: {
          sessionId: 'session-1',
          userId: 'user-1',
          updatedAt: now,
          lastEvaluatedAt: null,
          riskScore: 5,
          riskLevel: 'LOW',
          trustScore: 90,
          stepUpRequired: attempts === 2,
        },
        recentEvents: [
          {
            id: 'e',
            signals: [
              { name: 'impossible_travel', triggered: true, unknown: true },
            ],
            action: 'NO_ACTION',
            evaluatedAt: now,
            riskScoreBefore: 0,
            riskScoreAfter: 5,
          },
        ],
      }),
    ),
    http.get(`${base}/continuous-verification/device-posture/session-1`, () =>
      HttpResponse.json([
        { osType: attempts === 2 ? 'NewOS' : 'OldOS', reportedAt: now },
      ]),
    ),
    http.get(`${base}/continuous-verification/network-context/session-1`, () =>
      HttpResponse.json([
        {
          geoCity: attempts === 2 ? 'Rabat' : 'Cairo',
          ipAddress: '192.0.2.1',
          capturedAt: now,
        },
      ]),
    ),
    http.post(`${base}/session-risk/session-1/evaluate`, () => {
      attempts++;
      return HttpResponse.json({}, { status: attempts === 1 ? 500 : 200 });
    }),
  );
  const user = userEvent.setup();
  render(<SessionRiskDetailPage />, {
    initialUrl: '/console/realms/acme/risk-sessions/session-1',
    routePattern: '/console/realms/:name/risk-sessions/:sessionId',
  });
  expect(await screen.findByText('No triggered signals')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Re-evaluate Risk' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent(
    /mark the session for termination/,
  );
  expect(attempts).toBe(0);
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /server returned an error/i,
  );
  expect(screen.getByRole('alertdialog')).toContainElement(
    screen.getByRole('alert'),
  );
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(
    await screen.findByText('Session risk re-evaluated.'),
  ).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(await screen.findByText('Rabat')).toBeInTheDocument();
  expect(await screen.findByText('NewOS')).toBeInTheDocument();
  expect(await screen.findByText('Step-up Required')).toBeInTheDocument();
});

it('shows policy terminations on the dashboard even at low scores', async () => {
  const base = '/admin/realms/acme/continuous-verification';
  const now = '2026-12-01T12:00:00Z';
  server.use(
    http.get(`${base}/dashboard`, () =>
      HttpResponse.json({
        period: { from: now, to: now },
        activeSessions: 1,
        totalEvaluations: 1,
        stepUpTriggered: 0,
        sessionsTerminated: 0,
        avgRiskScore: 5,
        avgTrustScore: 90,
        distribution: { LOW: 1, MEDIUM: 0, HIGH: 0, CRITICAL: 0 },
        trend: [],
      }),
    ),
    http.get(`${base}/session-profiles`, () =>
      HttpResponse.json({
        items: [
          {
            id: 'p',
            sessionId: 'session-1',
            userId: 'user-1',
            lastEvaluatedAt: null,
            riskScore: 5,
            riskLevel: 'LOW',
            trustScore: 90,
            terminateSession: true,
          },
        ],
      }),
    ),
  );
  render(<ContinuousRiskDashboard />, {
    initialUrl: '/console/realms/acme/risk-dashboard',
    routePattern: '/console/realms/:name/risk-dashboard',
  });
  expect(await screen.findByText('Terminate session')).toBeInTheDocument();
  expect(screen.getByText('Termination events')).toBeInTheDocument();
  expect(screen.getByText('Step-up events')).toBeInTheDocument();
  expect(screen.getByText('—')).toBeInTheDocument();
});

it('retries dashboard and profile loads separately without presenting an error as zero sessions', async () => {
  const base = '/admin/realms/acme/continuous-verification';
  const user = userEvent.setup();
  server.use(
    http.get(
      `${base}/dashboard`,
      () => new HttpResponse(null, { status: 500 }),
    ),
    http.get(
      `${base}/session-profiles`,
      () => new HttpResponse(null, { status: 503 }),
      { once: true },
    ),
    http.get(`${base}/session-profiles`, () =>
      HttpResponse.json({ items: [] }),
    ),
  );
  render(<ContinuousRiskDashboard />, {
    initialUrl: '/console/realms/acme/risk-dashboard',
    routePattern: '/console/realms/:name/risk-dashboard',
  });
  expect(
    await screen.findByText('Could not load the risk dashboard.'),
  ).toBeInTheDocument();
  expect(
    await screen.findByText('Could not load session profiles.'),
  ).toBeInTheDocument();
  expect(screen.queryByText(/requiring attention|No high-risk/)).toBeNull();
  await user.click(screen.getAllByRole('button', { name: 'Try again' })[1]);
  expect(await screen.findByText(/No high-risk sessions/)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Could not load the risk dashboard.',
  );
});

it('distinguishes empty telemetry from unavailable network context', async () => {
  const base = '/admin/realms/acme';
  server.use(
    http.get(`${base}/session-risk/session-1`, () =>
      HttpResponse.json({
        profile: {
          sessionId: 'session-1',
          userId: 'user-1',
          updatedAt: '2026-12-01T12:00:00Z',
          riskScore: 30,
          riskLevel: 'MEDIUM',
          trustScore: 70,
        },
        recentEvents: [],
      }),
    ),
    http.get(`${base}/continuous-verification/device-posture/session-1`, () =>
      HttpResponse.json([]),
    ),
    http.get(
      `${base}/continuous-verification/network-context/session-1`,
      () => new HttpResponse(null, { status: 403 }),
    ),
  );
  render(<SessionRiskDetailPage />, {
    initialUrl: '/console/realms/acme/risk-sessions/session-1',
    routePattern: '/console/realms/:name/risk-sessions/:sessionId',
  });
  expect(
    await screen.findByText('No device posture reports.'),
  ).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load network context.',
  );
  expect(screen.queryByText('No network context reports.')).toBeNull();
});
