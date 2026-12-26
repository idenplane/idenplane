import { describe, it, expect } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import ConsentCategoriesListPage from '../ConsentCategoriesListPage';
import ConsentStatisticsPage from '../ConsentStatisticsPage';
import ConsentCategoryDetailPage from '../ConsentCategoryDetailPage';

const REALM = 'test-realm';

describe('ConsentCategoriesListPage', () => {
  const renderPage = () =>
    render(<ConsentCategoriesListPage />, {
      initialUrl: `/console/realms/${REALM}/consent-categories`,
      routePattern: '/console/realms/:name/consent-categories',
    });

  it('renders categories by display name and key', async () => {
    renderPage();
    await screen.findByText('Marketing');
    expect(screen.getByText('Analytics')).toBeInTheDocument();
    // keys rendered in their own column
    expect(screen.getByText('marketing')).toBeInTheDocument();
    expect(screen.getByText('analytics')).toBeInTheDocument();
  });
});

describe('ConsentStatisticsPage', () => {
  const renderPage = () =>
    render(<ConsentStatisticsPage />, {
      initialUrl: `/console/realms/${REALM}/consent-statistics`,
      routePattern: '/console/realms/:name/consent-statistics',
    });

  it('renders the action-window metrics and per-category grants', async () => {
    renderPage();
    // total consents
    await screen.findByText('42');
    // action window values (24h=8, 7d=25, 30d=60)
    expect(screen.getByText('25')).toBeInTheDocument();
    expect(screen.getByText('60')).toBeInTheDocument();
    // category breakdown: name + totalGrants
    expect(screen.getByText('Marketing')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();
  });
});

describe('ConsentCategoryDetailPage', () => {
  it('create mode shows editable key + display name fields', async () => {
    render(<ConsentCategoryDetailPage />, {
      initialUrl: `/console/realms/${REALM}/consent-categories/new`,
      routePattern: '/console/realms/:name/consent-categories/:categoryId',
    });
    expect(
      screen.getByRole('heading', { name: /create consent category/i }),
    ).toBeInTheDocument();
    const key = screen.getByLabelText('Key') as HTMLInputElement;
    expect(key).toBeEnabled();
    expect(screen.getByLabelText('Display Name')).toBeInTheDocument();
    // scope→category mapping input
    expect(screen.getByLabelText('Governed Scopes')).toBeInTheDocument();
  });

  it('edit mode loads the category and shows usage statistics', async () => {
    render(<ConsentCategoryDetailPage />, {
      initialUrl: `/console/realms/${REALM}/consent-categories/cat-1`,
      routePattern: '/console/realms/:name/consent-categories/:categoryId',
    });
    // displayName seeded into the form
    await screen.findByDisplayValue('Marketing');
    // key field is immutable in edit mode
    const key = screen.getByLabelText('Key') as HTMLInputElement;
    expect(key).toBeDisabled();
    // per-category stats panel
    await screen.findByText('Usage');
    expect(screen.getByText('Total Grants')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();
  });
});

it('asks before publishing a changed policy and sends the enabled setting', async () => {
  let payload: unknown;
  server.use(
    http.put(
      '/admin/realms/:name/consent-categories/:id',
      async ({ request }) => {
        payload = await request.json();
        return HttpResponse.json({});
      },
    ),
  );
  render(<ConsentCategoryDetailPage />, {
    initialUrl: '/console/realms/test-realm/consent-categories/cat-1',
    routePattern: '/console/realms/:name/consent-categories/:categoryId',
  });
  const field = await screen.findByLabelText('Policy version');
  fireEvent.change(field, { target: { value: '2.0' } });
  fireEvent.click(screen.getByLabelText('Enabled'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = within(screen.getByRole('alertdialog'));
  expect(payload).toBeUndefined();
  fireEvent.click(
    dialog.getByRole('button', { name: 'Publish policy version' }),
  );
  await screen.findByText('Consent category updated successfully');
  expect(payload).toMatchObject({ policyVersion: '2.0', enabled: false });
});

it('loads disabled categories alongside their active policy version', async () => {
  let includeDisabled: string | null = null;
  server.use(
    http.get('/admin/realms/:name/consent-categories', ({ request }) => {
      includeDisabled = new URL(request.url).searchParams.get(
        'includeDisabled',
      );
      return HttpResponse.json([
        {
          id: 'id',
          displayName: 'Email',
          key: 'email',
          enabled: false,
          policyVersion: 'v3',
          createdAt: '2026-01-01',
        },
      ]);
    }),
  );
  render(<ConsentCategoriesListPage />, {
    initialUrl: '/console/realms/test-realm/consent-categories',
    routePattern: '/console/realms/:name/consent-categories',
  });
  await screen.findByText('Disabled');
  expect(screen.getByText('v3')).toBeInTheDocument();
  expect(includeDisabled).toBe('true');
});

it('confirms an initial publication and keeps refused changes in the dialog', async () => {
  let posted = false;
  server.use(
    http.post('/admin/realms/:name/consent-categories', () => {
      posted = true;
      return HttpResponse.json({}, { status: 409 });
    }),
  );
  render(<ConsentCategoryDetailPage />, {
    initialUrl: '/console/realms/test-realm/consent-categories/new',
    routePattern: '/console/realms/:name/consent-categories/:categoryId',
  });
  fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'news' } });
  fireEvent.change(screen.getByLabelText('Display Name'), {
    target: { value: 'News' },
  });
  const version = screen.getByLabelText('Policy version');
  fireEvent.change(version, { target: { value: 'first' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  const dialog = within(screen.getByRole('alertdialog'));
  expect(posted).toBe(false);
  fireEvent.click(
    dialog.getByRole('button', { name: 'Publish policy version' }),
  );
  await dialog.findByText(/conflicts with existing data/);
  expect(version).toHaveValue('first');
  expect(posted).toBe(true);
});
