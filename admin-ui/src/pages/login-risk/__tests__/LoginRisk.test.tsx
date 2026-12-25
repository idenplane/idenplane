import { expect, it } from 'vitest';
import { Route, Routes } from 'react-router';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import LoginRiskPage from '../LoginRiskPage';
import LoginRiskDetailPage from '../LoginRiskDetailPage';

const api = '/admin/realms/acme/risk-assessments';
const assessment = {
  id: 'ra1',
  loginEventId: 'evt',
  userId: 'u1',
  ipAddress: '203.0.113.7',
  riskLevel: 'HIGH',
  riskScore: 72,
  action: 'STEP_UP',
  createdAt: '2026-11-23T14:00:00Z',
  deviceFingerprint: 'browser-id',
  geoLocation: 'Cairo',
  userAgent: 'Example agent',
  signals: [
    {
      name: 'new_device',
      score: 30,
      weight: 1,
      triggered: true,
      reason: 'Device first seen',
    },
  ],
};
const dashboard = {
  period: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
  total: 61,
  avgRiskScore: 43,
  blocked: 7,
  stepUp: 14,
  distribution: { LOW: 20, MEDIUM: 19, HIGH: 13, CRITICAL: 9 },
  trend: [{ date: '2026-11-23', total: 12, blocked: 3, stepUp: 4 }],
};

function open(suffix = '') {
  return render(
    <Routes>
      <Route
        path="/console/realms/:name/login-risk"
        element={<LoginRiskPage />}
      />
      <Route
        path="/console/realms/:name/login-risk/:id"
        element={<LoginRiskDetailPage />}
      />
    </Routes>,
    { initialUrl: '/console/realms/acme/login-risk' + suffix },
  );
}

it('shows the unfiltered dashboard, pages and filters assessments, then loads the selected signal breakdown', async () => {
  const user = userEvent.setup();
  const requests: URLSearchParams[] = [];
  let summaryCalls = 0;
  server.use(
    http.get(api + '/dashboard', () => {
      summaryCalls++;
      return HttpResponse.json(dashboard);
    }),
    http.get(api, ({ request }) => {
      const q = new URL(request.url).searchParams;
      requests.push(q);
      return HttpResponse.json({
        items: [{ ...assessment, signals: [] }],
        total: q.has('userId') ? 1 : 61,
        first: Number(q.get('first')),
        max: 50,
      });
    }),
    http.get(api + '/ra1', () => HttpResponse.json(assessment)),
  );
  open();
  expect(await screen.findByText('43')).toBeInTheDocument();
  expect(screen.getByText('61')).toBeInTheDocument();
  expect(screen.getByText('13')).toBeInTheDocument();
  await user.click(screen.getByText('Daily activity'));
  expect(screen.getByRole('row', { name: /2026-11-23/ })).toHaveTextContent(
    '1234',
  );
  await user.click(await screen.findByRole('button', { name: 'Next' }));
  await waitFor(() => expect(requests.at(-1)?.get('first')).toBe('50'));
  await user.selectOptions(screen.getByLabelText('Risk level'), 'HIGH');
  await user.selectOptions(screen.getByLabelText('Decision'), 'STEP_UP');
  fireEvent.change(screen.getByLabelText('User ID'), {
    target: { value: 'u1' },
  });
  await waitFor(() =>
    expect(Object.fromEntries(requests.find((q) => q.has('userId'))!)).toEqual({
      first: '0',
      max: '50',
      riskLevel: 'HIGH',
      action: 'STEP_UP',
      userId: 'u1',
    }),
  );
  expect(summaryCalls).toBe(1);
  const row = await screen.findByRole('row', { name: /u1/ });
  expect(row).toHaveTextContent('Step up');
  await user.click(within(row).getByRole('link'));
  expect(await screen.findByText('Device first seen')).toBeInTheDocument();
  expect(screen.getByText('browser-id')).toBeInTheDocument();
  expect(screen.getByText('Cairo')).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /new_device/ })).toHaveTextContent(
    'Yes',
  );
});

it('keeps overview failures separate from an empty list and retries independently', async () => {
  const user = userEvent.setup();
  server.use(
    http.get(api + '/dashboard', () => HttpResponse.error(), { once: true }),
    http.get(api + '/dashboard', () =>
      HttpResponse.json({ ...dashboard, total: 0, trend: [] }),
    ),
    http.get(api, () =>
      HttpResponse.json({ items: [], total: 0, first: 0, max: 50 }),
    ),
  );
  open();
  expect(
    await screen.findByText('No matching login assessments.'),
  ).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load the login risk summary.',
  );
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(
    await screen.findByText('No login assessments in the last 30 days.'),
  ).toBeInTheDocument();
});

it('handles an assessment that no longer exists', async () => {
  server.use(
    http.get(api + '/gone', () => new HttpResponse(null, { status: 404 })),
  );
  open('/gone');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Login assessment not found.',
  );
  expect(
    screen.queryByRole('button', { name: 'Try again' }),
  ).not.toBeInTheDocument();
});

it('retries a temporary detail failure and identifies a missing signal list', async () => {
  const user = userEvent.setup();
  server.use(
    http.get(api + '/ra1', () => HttpResponse.error(), { once: true }),
    http.get(api + '/ra1', () =>
      HttpResponse.json({ ...assessment, signals: [] }),
    ),
  );
  open('/ra1');
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No signals recorded.')).toBeInTheDocument();
});
