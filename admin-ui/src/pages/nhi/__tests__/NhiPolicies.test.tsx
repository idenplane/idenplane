import { afterEach, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { mockMe, SignedIn } from '../../../test/signedIn';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import NhiListPage from '../NhiListPage';

const path = '/admin/realms/test-realm/nhi/credential-policies';
const options = {
  initialUrl: '/console/realms/test-realm/nhi',
  routePattern: '/console/realms/:name/nhi',
};
const button = (name: string) => screen.getByRole('button', { name });

afterEach(resetI18nForTests);

it('creates and edits policies, clears limits and keeps a failed delete open for retry', async () => {
  let policy: Record<string, unknown> | null = null;
  let attempts = 0;
  server.use(
    http.get(path, () => HttpResponse.json(policy ? [policy] : [])),
    http.post(path, async ({ request }) => {
      policy = { id: 'one', ...((await request.json()) as object) };
      return HttpResponse.json(policy, { status: 201 });
    }),
    http.put(path + '/one', async ({ request }) => {
      policy = { id: 'one', ...((await request.json()) as object) };
      return HttpResponse.json(policy);
    }),
    http.delete(path + '/one', () => {
      if (++attempts === 1)
        return HttpResponse.json({ message: 'Conflict' }, { status: 409 });
      policy = null;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  const { queryClient } = render(<NhiListPage />, options);
  const rotation = ['nhi-rotation-status', 'test-realm'];
  queryClient.setQueryData(rotation, { policies: [] });
  await user.click(button('Credential policies'));
  await screen.findByText(/No credential policies/);
  await user.click(button('Create credential policy'));
  await user.type(screen.getByLabelText('Name'), 'Workloads');
  await user.type(screen.getByLabelText('Description'), 'Hardware');
  await user.selectOptions(
    screen.getByLabelText('Credential Type'),
    'CERTIFICATE',
  );
  await user.type(screen.getByLabelText('Requests per day'), '50');
  await user.click(screen.getByLabelText('Send rotation reminders'));
  await user.click(screen.getByLabelText('Require IP restrictions'));
  await user.click(button('Create'));
  expect(
    await screen.findByText('Credential policy created.'),
  ).toBeInTheDocument();
  expect(policy).toMatchObject({
    name: 'Workloads',
    description: 'Hardware',
    enabled: true,
    priority: 0,
    credentialType: 'CERTIFICATE',
    rotationIntervalDays: 90,
    rotationBeforeDays: 7,
    rotationOverlapSeconds: 86400,
    maxCredentialAgeDays: 365,
    maxRequestsPerDay: 50,
    maxRequestsPerMonth: null,
    rateLimitPerMinute: null,
    requireCertificate: false,
    requireIpRestriction: true,
    requireAuditLogging: true,
    autoRotate: true,
  });
  expect(queryClient.getQueryState(rotation)?.isInvalidated).toBe(true);
  const row = (await screen.findByText('Workloads')).closest('tr')!;
  await user.click(within(row).getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('Require IP restrictions')).toBeChecked();
  await user.clear(screen.getByLabelText('Description'));
  await user.clear(screen.getByLabelText('Requests per day'));
  await user.clear(screen.getByLabelText('Certificate overlap (seconds)'));
  await user.type(screen.getByLabelText('Certificate overlap (seconds)'), '0');
  await user.click(screen.getByLabelText('Enabled'));
  await user.click(button('Save Changes'));
  expect(
    await screen.findByText('Credential policy updated.'),
  ).toBeInTheDocument();
  expect(policy).toMatchObject({
    maxRequestsPerDay: null,
    description: '',
    rotationOverlapSeconds: 0,
    enabled: false,
  });
  await user.click(button('Delete'));
  expect(attempts).toBe(0);
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Workloads');
  await user.click(button('Confirm'));
  expect(screen.getByRole('alertdialog')).toContainElement(
    await screen.findByRole('alert'),
  );
  await user.click(button('Confirm'));
  expect(
    await screen.findByText('Credential policy deleted.'),
  ).toBeInTheDocument();
  expect(await screen.findByText(/No credential policies/)).toBeInTheDocument();
  expect(attempts).toBe(2);
});

it('retries a list error and preserves a rejected form with focus on the invalid field', async () => {
  let sends = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  server.use(
    http.get(path, () => new HttpResponse(null, { status: 503 }), {
      once: true,
    }),
    http.get(path, () => HttpResponse.json([])),
    http.post(path, async () => {
      sends++;
      await pending;
      return HttpResponse.json(
        { message: 'Check the policy name', errors: { name: ['is required'] } },
        { status: 400 },
      );
    }),
  );
  render(<NhiListPage />, options);
  fireEvent.click(button('Credential policies'));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load credential policies',
  );
  expect(screen.queryByText(/No credential policies/)).toBeNull();
  fireEvent.click(button('Try again'));
  await screen.findByText(/No credential policies/);
  fireEvent.click(button('Create credential policy'));
  const name = screen.getByLabelText('Name');
  fireEvent.change(name, { target: { value: 'Duplicate' } });
  fireEvent.submit(name.closest('form')!);
  fireEvent.submit(name.closest('form')!);
  await waitFor(() =>
    expect(button('Create')).toHaveAttribute('aria-busy', 'true'),
  );
  expect(button('Create')).toBeDisabled();
  finish();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Check the policy name',
  );
  expect(name).toHaveFocus();
  expect(name).toHaveAccessibleDescription('This field is required');
  expect(name).toHaveValue('Duplicate');
  expect(sends).toBe(1);
});

it('shows policy reads in Arabic without exposing registration or policy writes to a viewer', async () => {
  mockMe({ roles: ['view-only'] });
  await setLanguage('ar');
  server.use(
    http.get(path, () =>
      HttpResponse.json([
        {
          id: 'one',
          name: 'Legacy',
          enabled: true,
          priority: 1,
          rotationIntervalDays: 10,
          credentialType: 'MTLS',
        },
      ]),
    ),
  );
  render(
    <SignedIn>
      <NhiListPage />
    </SignedIn>,
    options,
  );
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'تسجيل أجهزة' })).toBeNull(),
  );
  fireEvent.click(button('سياسات بيانات الاعتماد'));
  expect(await screen.findByText('Legacy')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'إنشاء سياسة لبيانات الاعتماد' }),
  ).toBeNull();
  expect(
    within(screen.getByText('Legacy').closest('tr')!).queryByRole('button'),
  ).toBeNull();
});
