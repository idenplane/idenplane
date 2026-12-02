import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import type { AuthPolicy } from '../../../api/authorization';
import PolicyListPage from '../PolicyListPage';
import PolicyCreatePage from '../PolicyCreatePage';
import PolicyDetailPage from '../PolicyDetailPage';
import { parseConditions, policyInputFrom, emptyPolicyForm } from '../policyForm';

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
    subjectConditions: [{ field: 'subject.roles', operator: 'contains', value: 'contractor' }],
    resourceConditions: [{ field: 'resource.type', operator: 'equals', value: 'report' }],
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
  it('lists the policies as the API returns them', async () => {
    server.use(
      http.get('/admin/realms/:name/policies', () =>
        HttpResponse.json([makePolicy(), makePolicy({ id: 'policy-2', name: 'allow-all', effect: 'ALLOW', clientId: null, priority: 0, subjectConditions: null, resourceConditions: null })]),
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
      screen.getByText('subject.roles contains "contractor"; resource.type equals "report"'),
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
        return HttpResponse.json(makePolicy({ id: 'new-policy' }), { status: 201 });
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
    await user.selectOptions(screen.getByLabelText(/combine conditions/i), 'OR');
    await user.type(screen.getByLabelText(/client \(optional\)/i), 'reports-api');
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
    expect(sent).toEqual({
      name: 'deny-contractors',
      enabled: true,
      effect: 'DENY',
      priority: 10,
      logic: 'OR',
      clientId: 'reports-api',
      subjectConditions: [{ field: 'subject.roles', operator: 'contains', value: 'contractor' }],
      resourceConditions: [],
      actionConditions: [{ field: 'action', operator: 'in', value: ['read', 'list'] }],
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

    expect(await screen.findByText(/condition 1: unknown operator "includes"/i)).toBeInTheDocument();
    expect(sent).toBeNull();
  });
});

describe('PolicyDetailPage', () => {
  let saved: Record<string, unknown> | null;
  let tested: Record<string, unknown> | null;

  beforeEach(() => {
    saved = null;
    tested = null;
    server.use(
      http.get('/admin/realms/:name/policies/:id', () => HttpResponse.json(makePolicy())),
      http.put('/admin/realms/:name/policies/:id', async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makePolicy());
      }),
      http.post('/admin/realms/:name/policies/:id/test', async ({ request }) => {
        tested = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          { matched: true, effect: 'DENY', detail: { policyId: 'policy-1' } },
          { status: 201 },
        );
      }),
    );
  });

  function renderDetail() {
    return render(<PolicyDetailPage />, {
      initialUrl: '/console/realms/acme/authorization-policies/policy-1',
      routePattern: '/console/realms/:name/authorization-policies/:policyId',
    });
  }

  it('shows the stored policy and saves it in the API shape', async () => {
    const user = userEvent.setup();
    renderDetail();

    expect(await screen.findByDisplayValue('deny-contractors')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /deny/i })).toBeChecked();
    expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
    expect(screen.getByLabelText(/client \(optional\)/i)).toHaveValue('reports-api');
    expect((screen.getByLabelText(/subject conditions/i) as HTMLTextAreaElement).value).toContain(
      '"operator": "contains"',
    );

    await user.clear(screen.getByLabelText(/client \(optional\)/i));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toEqual({
      name: 'deny-contractors',
      description: 'No reports for contractors',
      enabled: true,
      effect: 'DENY',
      priority: 10,
      logic: 'AND',
      // Emptied: null clears the client scope.
      clientId: null,
      subjectConditions: [{ field: 'subject.roles', operator: 'contains', value: 'contractor' }],
      resourceConditions: [{ field: 'resource.type', operator: 'equals', value: 'report' }],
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
    expect(tested).toMatchObject({
      subject: { roles: ['admin'] },
      resource: { type: 'report' },
      action: 'read',
    });
  });

  it('refuses a test request without an action', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByDisplayValue('deny-contractors');

    setValue(screen.getByLabelText(/request \(json\)/i), '{ "subject": {}, "resource": {} }');
    await user.click(screen.getByRole('button', { name: /run test/i }));

    expect(await screen.findByText('"action" must be a non-empty string.')).toBeInTheDocument();
    expect(tested).toBeNull();
  });
});

describe('policyForm', () => {
  it.each([
    ['not JSON', '[{', 'Invalid JSON.'],
    ['an object', '{}', 'Must be a JSON array'],
    ['in without an array', '[{ "field": "action", "operator": "in", "value": "read" }]', 'needs an array value'],
    ['greaterThan without a number', '[{ "field": "subject.attributes.level", "operator": "greaterThan", "value": "high" }]', 'needs a numeric value'],
    ['no value', '[{ "field": "action", "operator": "equals" }]', '"value" is required'],
  ])('refuses %s', (_name, text, message) => {
    expect(parseConditions(text).error).toContain(message);
  });

  it('accepts an empty list and an empty box', () => {
    expect(parseConditions('[]').conditions).toEqual([]);
    expect(parseConditions('  ').conditions).toEqual([]);
  });

  it('refuses a negative priority', () => {
    const { input, errors } = policyInputFrom({ ...emptyPolicyForm(), name: 'x1', priority: '-1' }, false);
    expect(input).toBeUndefined();
    expect(errors.priority).toBeDefined();
  });
});
