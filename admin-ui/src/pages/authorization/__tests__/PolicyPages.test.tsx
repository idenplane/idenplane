import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { mockMe, SignedIn } from '../../../test/signedIn';
import { render } from '../../../test/utils';
import type { AuthPolicy } from '../../../api/authorization';
import PolicyListPage from '../PolicyListPage';
import PolicyCreatePage from '../PolicyCreatePage';
import PolicyDetailPage from '../PolicyDetailPage';
import {
  parseConditions,
  policyInputFrom,
  emptyPolicyForm,
} from '../policyForm';

function makePolicy(overrides: Partial<AuthPolicy> = {}): AuthPolicy {
  return {
    id: 'policy-1',
    realmId: 'realm-1',
    name: 'deny-contractors',
    description: 'No reports for contractors',
    enabled: true,
    effect: 'DENY',
    priority: 10,
    logic: 'AND',
    clientId: 'reports-api',
    subjectConditions: [
      { field: 'subject.roles', operator: 'contains', value: 'contractor' },
    ],
    resourceConditions: [
      { field: 'resource.type', operator: 'equals', value: 'report' },
    ],
    actionConditions: null,
    environmentConditions: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

/** Sets a field's value at once: typing `{` or `[` means something to user-event. */
function setValue(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } });
}

describe('PolicyListPage', () => {
  it('keeps both decision POST actions off the page for a view-only admin', async () => {
    mockMe({ roles: ['view-only'] });
    server.use(
      http.get('/admin/realms/:name/policies', () =>
        HttpResponse.json([makePolicy()]),
      ),
    );
    render(
      <SignedIn>
        <PolicyListPage />
      </SignedIn>,
      {
        initialUrl: '/console/realms/acme/authorization-policies',
        routePattern: '/console/realms/:name/authorization-policies',
      },
    );
    await screen.findByText('deny-contractors');
    await waitFor(() =>
      expect(screen.queryByText('Test a decision')).toBeNull(),
    );
    expect(screen.queryByText('Create Policy')).toBeNull();
  });

  it('distinguishes a failed list from an empty realm and retries', async () => {
    server.use(
      http.get(
        '/admin/realms/:name/policies',
        () => HttpResponse.json({}, { status: 503 }),
        { once: true },
      ),
      http.get('/admin/realms/:name/policies', () => HttpResponse.json([])),
    );
    render(<PolicyListPage />, {
      initialUrl: '/console/realms/acme/authorization-policies',
      routePattern: '/console/realms/:name/authorization-policies',
    });
    expect(await screen.findByText('Failed to load policies.')).toBeVisible();
    expect(screen.queryByText(/No authorization policies/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/No authorization policies/)).toBeVisible();
  });

  it('lists the policies as the API returns them', async () => {
    server.use(
      http.get('/admin/realms/:name/policies', () =>
        HttpResponse.json([
          makePolicy(),
          makePolicy({
            id: 'policy-2',
            name: 'allow-all',
            effect: 'ALLOW',
            clientId: null,
            priority: 0,
            subjectConditions: null,
            resourceConditions: null,
          }),
        ]),
      ),
      http.get('/admin/realms/:name/users', () => HttpResponse.json([])),
    );
    render(<PolicyListPage />, {
      initialUrl: '/console/realms/acme/authorization-policies',
      routePattern: '/console/realms/:name/authorization-policies',
    });

    expect(await screen.findByText('deny-contractors')).toBeInTheDocument();
    expect(screen.getByText('Deny')).toBeInTheDocument();
    expect(screen.getByText('Allow')).toBeInTheDocument();
    expect(screen.getByText('reports-api')).toBeInTheDocument();
    expect(screen.getByText('All clients')).toBeInTheDocument();
    expect(
      screen.getByText(
        'subject.roles contains "contractor"; resource.type equals "report"',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('No conditions')).toBeInTheDocument();
  });
});

describe('PolicyCreatePage', () => {
  let sent: Record<string, unknown> | null;

  beforeEach(() => {
    sent = null;
    server.use(
      http.post('/admin/realms/:name/policies', async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makePolicy({ id: 'new-policy' }), {
          status: 201,
        });
      }),
    );
  });

  function renderCreate() {
    return render(<PolicyCreatePage />, {
      initialUrl: '/console/realms/acme/authorization-policies/new',
      routePattern: '/console/realms/:name/authorization-policies/new',
    });
  }

  it('sends the fields the policies API takes', async () => {
    const user = userEvent.setup();
    renderCreate();

    await user.type(screen.getByLabelText(/^name$/i), 'deny-contractors');
    await user.click(screen.getByRole('radio', { name: /deny/i }));
    setValue(screen.getByLabelText(/^priority$/i), '10');
    await user.selectOptions(
      screen.getByLabelText(/combine conditions/i),
      'OR',
    );
    await user.type(
      screen.getByLabelText(/client \(optional\)/i),
      'reports-api',
    );
    setValue(
      screen.getByLabelText(/subject conditions/i),
      '[{ "field": "subject.roles", "operator": "contains", "value": "contractor" }]',
    );
    setValue(
      screen.getByLabelText(/action conditions/i),
      '[{ "field": "action", "operator": "in", "value": ["read", "list"] }]',
    );
    await user.click(screen.getByRole('button', { name: /create policy/i }));

    await waitFor(() => expect(sent).not.toBeNull());
    expect(await screen.findByText('Policy created.')).toBeVisible();
    expect(sent).toEqual({
      name: 'deny-contractors',
      enabled: true,
      effect: 'DENY',
      priority: 10,
      logic: 'OR',
      clientId: 'reports-api',
      subjectConditions: [
        { field: 'subject.roles', operator: 'contains', value: 'contractor' },
      ],
      resourceConditions: [],
      actionConditions: [
        { field: 'action', operator: 'in', value: ['read', 'list'] },
      ],
      environmentConditions: [],
    });
  });

  it('does not send a condition the engine cannot evaluate', async () => {
    const user = userEvent.setup();
    renderCreate();

    await user.type(screen.getByLabelText(/^name$/i), 'typo');
    setValue(
      screen.getByLabelText(/subject conditions/i),
      '[{ "field": "subject.roles", "operator": "includes", "value": "admin" }]',
    );
    await user.click(screen.getByRole('button', { name: /create policy/i }));

    expect(
      await screen.findByText(/condition 1: unknown operator "includes"/i),
    ).toBeInTheDocument();
    expect(sent).toBeNull();
    expect(screen.getByLabelText(/subject conditions/i)).toHaveFocus();
  });
});

describe('PolicyDetailPage', () => {
  let saved: Record<string, unknown> | null;
  let tested: Record<string, unknown> | null;

  beforeEach(() => {
    saved = null;
    tested = null;
    server.use(
      http.get('/admin/realms/:name/policies/:id', () =>
        HttpResponse.json(makePolicy()),
      ),
      http.put('/admin/realms/:name/policies/:id', async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makePolicy());
      }),
      http.post(
        '/admin/realms/:name/policies/:id/test',
        async ({ request }) => {
          tested = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(
            { matched: true, effect: 'DENY', detail: { policyId: 'policy-1' } },
            { status: 201 },
          );
        },
      ),
    );
  });

  function renderDetail() {
    return render(<PolicyDetailPage />, {
      initialUrl: '/console/realms/acme/authorization-policies/policy-1',
      routePattern: '/console/realms/:name/authorization-policies/:policyId',
    });
  }

  it('allows retry after a failed detail request and reserves not found for 404', async () => {
    server.use(
      http.get(
        '/admin/realms/:name/policies/:id',
        () => HttpResponse.json({}, { status: 500 }),
        { once: true },
      ),
      http.get('/admin/realms/:name/policies/:id', () =>
        HttpResponse.json({}, { status: 404 }),
      ),
    );
    renderDetail();
    expect(await screen.findByText('Failed to load the policy.')).toBeVisible();
    expect(screen.queryByText('Policy not found.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Policy not found.')).toBeVisible();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('shows refused deletion in the dialog and announces success on retry', async () => {
    let attempts = 0;
    server.use(
      http.delete('/admin/realms/:name/policies/:id', () => {
        attempts++;
        return attempts === 1
          ? HttpResponse.json({ message: 'Policy is in use' }, { status: 409 })
          : new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole('button', { name: 'Delete Policy' }),
    );
    const dialog = within(screen.getByRole('alertdialog'));
    const confirm = dialog.getByRole('button', { name: 'Confirm' });
    await user.click(confirm);
    expect(await dialog.findByText('Policy is in use')).toBeVisible();
    await user.click(confirm);
    expect(await screen.findByText('Policy deleted.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('keeps a rejected edit and associates the validation error with its field', async () => {
    server.use(
      http.put('/admin/realms/:name/policies/:id', () =>
        HttpResponse.json(
          { message: ['name must be at least 2 characters'] },
          { status: 400 },
        ),
      ),
    );
    renderDetail();
    const name = await screen.findByLabelText('Name');
    setValue(name, 'edited');
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(
      await screen.findByText('name must be at least 2 characters'),
    ).toBeVisible();
    expect(name).toHaveFocus();
    expect(name).toHaveValue('edited');
    expect(name).toHaveAccessibleDescription(/2/);
  });

  it('shows the stored policy and saves it in the API shape', async () => {
    const user = userEvent.setup();
    renderDetail();

    expect(
      await screen.findByDisplayValue('deny-contractors'),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /deny/i })).toBeChecked();
    expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
    expect(screen.getByLabelText(/client \(optional\)/i)).toHaveValue(
      'reports-api',
    );
    expect(
      (screen.getByLabelText(/subject conditions/i) as HTMLTextAreaElement)
        .value,
    ).toContain('"operator": "contains"');

    await user.clear(screen.getByLabelText(/client \(optional\)/i));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(
      await screen.findByText('Policy updated successfully.'),
    ).toBeVisible();
    expect(saved).toEqual({
      name: 'deny-contractors',
      description: 'No reports for contractors',
      enabled: true,
      effect: 'DENY',
      priority: 10,
      logic: 'AND',
      // Emptied: null clears the client scope.
      clientId: null,
      subjectConditions: [
        { field: 'subject.roles', operator: 'contains', value: 'contractor' },
      ],
      resourceConditions: [
        { field: 'resource.type', operator: 'equals', value: 'report' },
      ],
      actionConditions: [],
      environmentConditions: [],
    });
  });

  it('tests the policy with a request the test endpoint accepts', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByDisplayValue('deny-contractors');

    await user.click(screen.getByRole('button', { name: /run test/i }));

    expect(await screen.findByTestId('policy-test-outcome')).toHaveTextContent(
      'Matched: this policy would deny the request.',
    );
    setValue(screen.getByLabelText(/request \(json\)/i), '{}');
    expect(screen.queryByTestId('policy-test-outcome')).toBeNull();
    expect(tested).toMatchObject({
      subject: { roles: ['admin'] },
      resource: { type: 'report' },
      action: 'read',
    });
  });

  it('shows a server refusal on the test request without retaining an earlier result', async () => {
    const user = userEvent.setup();
    renderDetail();
    const run = await screen.findByRole('button', { name: 'Run Test' });
    await user.click(run);
    await screen.findByTestId('policy-test-outcome');
    server.use(
      http.post('/admin/realms/:name/policies/:id/test', () =>
        HttpResponse.json(
          { message: 'Unknown subject property' },
          { status: 400 },
        ),
      ),
    );
    await user.click(run);
    expect(await screen.findByText('Unknown subject property')).toBeVisible();
    expect(screen.queryByTestId('policy-test-outcome')).toBeNull();
    expect(screen.getByLabelText('Request (JSON)')).toHaveFocus();
  });

  it('refuses a test request without an action', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByDisplayValue('deny-contractors');

    setValue(
      screen.getByLabelText(/request \(json\)/i),
      '{ "subject": {}, "resource": {} }',
    );
    await user.click(screen.getByRole('button', { name: /run test/i }));

    expect(
      await screen.findByText('"action" must be a non-empty string.'),
    ).toBeInTheDocument();
    expect(tested).toBeNull();
  });
});

describe('policyForm', () => {
  it.each([
    ['not JSON', '[{', 'Invalid JSON.'],
    ['an object', '{}', 'Must be a JSON array'],
    [
      'in without an array',
      '[{ "field": "action", "operator": "in", "value": "read" }]',
      'needs an array value',
    ],
    [
      'greaterThan without a number',
      '[{ "field": "subject.attributes.level", "operator": "greaterThan", "value": "high" }]',
      'needs a numeric value',
    ],
    [
      'no value',
      '[{ "field": "action", "operator": "equals" }]',
      '"value" is required',
    ],
  ])('refuses %s', (_name, text, message) => {
    expect(parseConditions(text).error).toContain(message);
  });

  it('accepts an empty list and an empty box', () => {
    expect(parseConditions('[]').conditions).toEqual([]);
    expect(parseConditions('  ').conditions).toEqual([]);
  });

  it('refuses a negative priority', () => {
    const { input, errors } = policyInputFrom(
      { ...emptyPolicyForm(), name: 'x1', priority: '-1' },
      false,
    );
    expect(input).toBeUndefined();
    expect(errors.priority).toBeDefined();
  });
});
