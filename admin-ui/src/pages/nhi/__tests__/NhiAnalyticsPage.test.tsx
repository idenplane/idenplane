import { expect, it } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import NhiAnalyticsPage from '../NhiAnalyticsPage';

const path = '/admin/realms/test-realm/nhi';
const options = {
  initialUrl: '/console/realms/test-realm/nhi-analytics',
  routePattern: '/console/realms/:name/nhi-analytics',
};

it('reports server counts per policy, retries an independent audit failure, and filters activity', async () => {
  const filters: (string | null)[] = [];
  server.use(
    http.get(path + '/rotation-status', () =>
      HttpResponse.json({
        policies: [
          {
            policyId: 'one',
            policyName: 'Sensors',
            totalCredentials: 20,
            credentialsRequiringRotation: 12,
            dueForRotation: 10,
            mustRotate: 3,
          },
        ],
      }),
    ),
    http.get(
      path + '/audit-logs',
      () => new HttpResponse(null, { status: 500 }),
      { once: true },
    ),
    http.get(path + '/audit-logs', ({ request }) => {
      const success = new URL(request.url).searchParams.get('success');
      filters.push(success);
      return HttpResponse.json(
        success === null
          ? []
          : [
              {
                id: 'log',
                action: 'ACCESS_DENIED',
                success: false,
                createdAt: '2026-01-01T00:00:00Z',
              },
            ],
      );
    }),
  );
  render(<NhiAnalyticsPage />, options);
  expect(await screen.findByText('Sensors')).toBeInTheDocument();
  expect(
    screen.getByText('Requiring Rotation').parentElement,
  ).toHaveTextContent('12');
  expect(
    screen.getByText('In the rotation window').parentElement,
  ).toHaveTextContent('10');
  expect(screen.getByText('At maximum age').parentElement).toHaveTextContent(
    '3',
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load recent activity.',
  );
  expect(screen.queryByText(/No recent activity/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No recent activity')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Failed' }));
  expect(await screen.findByText('ACCESS_DENIED')).toBeInTheDocument();
  expect(filters).toEqual([null, 'false']);
});

it('keeps identity failures separate from a successful empty rotation summary', async () => {
  server.use(
    http.get(path, () => new HttpResponse(null, { status: 403 })),
    http.get(path + '/rotation-status', () =>
      HttpResponse.json({ policies: [] }),
    ),
    http.get(path + '/audit-logs', () => HttpResponse.json([])),
  );
  render(<NhiAnalyticsPage />, options);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /Failed to load non-human identities/,
  );
  expect(
    await screen.findByText('No enabled credential policies.'),
  ).toBeInTheDocument();
  expect(screen.queryByText('Total Identities')).toBeNull();
});
