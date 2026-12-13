import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/mocks/server';
import { render } from '../../test/utils';
import AdminEventsPage from '../events/AdminEventsPage';
import LoginEventsPage from '../events/LoginEventsPage';
import PendingRegistrationsPage from '../registration/PendingRegistrationsPage';
import WebhookDetailPage from '../webhooks/WebhookDetailPage';

const consoleBase = '/console/realms/test-realm';
const apiBase = '/admin/realms/test-realm';

describe('Console list pagination', () => {
  it.each([
    { path: 'events', route: 'events', component: <LoginEventsPage /> },
    { path: 'admin-events', route: 'admin-events', component: <AdminEventsPage /> },
    { path: 'webhooks/webhook-1/deliveries', route: 'webhooks/webhook-1', component: <WebhookDetailPage /> },
    { path: 'registration/pending', route: 'registration-approvals', component: <PendingRegistrationsPage /> },
  ])('loads the next page of $path and stops on the last page', async ({ path, route, component }) => {
    const pending = path === 'registration/pending';
    const webhook = path.startsWith('webhooks/');
    const size = pending ? 20 : 100;
    const rows = Array.from({ length: size + 1 }, (_, index) => ({
      id: `row-${index}`,
      userId: `result-${index}`,
      resourcePath: `result-${index}`,
      eventType: `result-${index}`,
      username: `result-${index}`,
      type: 'LOGIN',
      operationType: 'CREATE',
      resourceType: 'USER',
      createdAt: '2026-12-01T00:00:00.000Z',
    }));
    const requested: number[][] = [];
    server.use(
      http.get(`${pending ? '/realms/test-realm' : apiBase}/${path}`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        const first = Number(query.get('first') ?? 0);
        const max = Number(query.get('max') ?? size);
        requested.push([first, max]);
        const page = rows.slice(first, first + max);
        return HttpResponse.json(pending ? { users: page, total: rows.length } : page);
      }),
      http.get(`${apiBase}/webhooks/webhook-1`, () => HttpResponse.json({
        id: 'webhook-1',
        url: 'https://example.com/webhook',
        eventTypes: ['user.login'],
        enabled: true,
      })),
      http.get(`${apiBase}/webhooks/event-types`, () => HttpResponse.json([])),
    );

    const user = userEvent.setup();
    render(component, {
      initialUrl: `${consoleBase}/${route}`,
      routePattern: `/console/realms/:name/${webhook ? 'webhooks/:webhookId' : route}`,
    });

    const pager = await screen.findByRole('navigation', { name: 'Pagination' });
    expect(within(pager).getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.queryByText(`result-${size}`, { exact: true })).not.toBeInTheDocument();
    if (pending) expect(screen.getByText('21 pending approvals')).toBeVisible();
    else if (!webhook) expect(screen.getByText('100 events on this page')).toBeVisible();

    await user.click(within(pager).getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(`result-${size}`, { exact: true })).toBeVisible();
    const lastPager = screen.getByRole('navigation', { name: 'Pagination' });
    expect(within(lastPager).getByRole('button', { name: 'Previous' })).toBeEnabled();
    expect(within(lastPager).getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(requested).toEqual([[0, pending ? size : size + 1], [size, pending ? size : size + 1]]);
    if (!pending && !webhook) expect(screen.getByText('1 event on this page')).toBeVisible();
  });
});
