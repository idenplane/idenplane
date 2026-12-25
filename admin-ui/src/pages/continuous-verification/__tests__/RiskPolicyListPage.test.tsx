import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import RiskPolicyListPage from '../RiskPolicyListPage';

const path = '/admin/realms/acme/risk-policies';
afterEach(() => resetI18nForTests());

const policy = {
  id: 'one',
  name: 'Untrusted device',
  clientId: 'app',
  enabled: true,
  priority: 5,
  action: 'STEP_UP',
  riskScoreContribution: 5,
  cooldownSeconds: 0,
  conditions: { signal: 'device_posture' },
  neverMatches: false,
  updatedAt: '2026-12-01T12:00:00Z',
};

function show(policies: unknown[] = []) {
  server.use(http.get(path, () => HttpResponse.json(policies)));
  render(<RiskPolicyListPage />, {
    initialUrl: '/console/realms/acme/risk-policies',
    routePattern: '/console/realms/:name/risk-policies',
  });
  return userEvent.setup();
}

describe('Risk policies', () => {
  it('creates nested conditions by keyboard, tests a draft and clears stale results', async () => {
    const writes: unknown[] = [];
    const tests: unknown[] = [];
    server.use(
      http.post(path, async ({ request }) => {
        writes.push(await request.json());
        return HttpResponse.json(policy, { status: 201 });
      }),
      http.post(`${path}/test`, async ({ request }) => {
        tests.push(await request.json());
        return HttpResponse.json({
          matched: false,
          inScope: true,
          tree: {
            operator: 'all',
            matched: false,
            children: [
              { signal: 'device_posture', matched: true },
              {
                operator: 'any',
                matched: false,
                children: [{ signal: 'network_context', matched: false }],
              },
            ],
          },
        });
      }),
    );
    const user = show();
    const create = await screen.findByRole('button', { name: 'Create Policy' });
    create.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByLabelText(/Policy Name/)).toHaveFocus();
    const submit = screen.getByRole('button', { name: 'Create' });
    expect(submit).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Test policy' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Policy Name/), {
      target: { value: 'Combined' },
    });
    await user.selectOptions(screen.getByLabelText('Action'), 'TERMINATE');
    expect(screen.getByText(/without sending a message/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cooldown (seconds)'), {
      target: { value: '0' },
    });
    screen.getByRole('button', { name: 'Add signal' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByLabelText('Signal 1.1')).toHaveFocus();
    expect(submit).toBeDisabled();
    await user.selectOptions(
      screen.getByLabelText('Signal 1.1'),
      'device_posture',
    );
    await user.click(screen.getByRole('button', { name: 'Add group' }));
    expect(screen.getByLabelText('Signal 1.2.1')).toHaveFocus();
    await user.selectOptions(
      screen.getByLabelText('Signal 1.2.1'),
      'network_context',
    );
    const conditions = {
      all: [
        { signal: 'device_posture' },
        { any: [{ signal: 'network_context' }] },
      ],
    };
    const panel = within(screen.getByRole('group', { name: 'Test policy' }));
    await user.click(panel.getByRole('checkbox', { name: 'Device Posture' }));
    await user.click(panel.getByRole('button', { name: 'Test policy' }));
    expect(await panel.findByText('Policy does not match')).toBeInTheDocument();
    expect(panel.getByText('Matched')).toBeInTheDocument();
    expect(panel.getAllByText('Not matched')).toHaveLength(3);
    expect(tests).toEqual([
      { conditions, clientId: null, signals: ['device_posture'] },
    ]);
    expect(writes).toHaveLength(0);
    await user.click(panel.getByRole('checkbox', { name: 'Network Context' }));
    expect(panel.queryByText('Policy does not match')).not.toBeInTheDocument();
    await user.click(submit);
    await waitFor(() =>
      expect(writes[0]).toMatchObject({
        name: 'Combined',
        action: 'TERMINATE',
        cooldownSeconds: 0,
        conditions,
      }),
    );
  });

  it('edits a stored signal, changes the operator, and removes a nested group', async () => {
    let saved: unknown;
    server.use(
      http.put(`${path}/one`, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(policy);
      }),
    );
    const user = show([policy]);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Signal 1')).toHaveValue('device_posture');
    await user.click(screen.getByRole('button', { name: 'Put in a group' }));
    expect(screen.getByLabelText('Match rule for group 1')).toHaveFocus();
    await user.selectOptions(
      screen.getByLabelText('Match rule for group 1'),
      'any',
    );
    await user.click(screen.getByRole('button', { name: 'Add group' }));
    await user.click(
      screen.getByRole('button', { name: 'Remove condition 1.2' }),
    );
    expect(screen.getByLabelText('Match rule for group 1')).toHaveFocus();
    await user.selectOptions(
      screen.getByLabelText('Signal 1.1'),
      'impossible_travel',
    );
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() =>
      expect(saved).toMatchObject({
        conditions: { any: [{ signal: 'impossible_travel' }] },
        action: 'STEP_UP',
        clientId: 'app',
        cooldownSeconds: 0,
      }),
    );
  });

  it('warns about legacy conditions and requires a deliberate repair', async () => {
    const user = show([
      { ...policy, neverMatches: true, conditions: {}, enabled: false },
    ]);
    expect(await screen.findByText(/Never matches/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disabled' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const save = screen.getByRole('button', { name: /save changes/i });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Add signal' }));
    const select = screen.getByLabelText('Signal 1.1');
    expect(within(select).getAllByRole('option')).toHaveLength(5);
    await user.selectOptions(select, 'behavioral_biometrics');
    expect(save).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: 'Remove condition 1.1' }),
    );
    expect(save).toBeDisabled();
  });

  it('limits depth and total nodes, including groups', async () => {
    const conditions = {
      all: [
        { all: [{ any: [{ all: [policy.conditions] }] }] },
        ...Array(27).fill(policy.conditions),
      ],
    };
    const user = show([{ ...policy, conditions }]);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(
      screen
        .getAllByRole('button', { name: 'Add signal' })
        .every((b) => b.hasAttribute('disabled')),
    ).toBe(true);
    await user.click(
      screen.getByRole('button', { name: 'Remove condition 1.2' }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Remove condition 1.2' }),
    );
    const deepest = within(
      screen.getByRole('group', { name: 'Group 1.1.1.1' }),
    );
    expect(deepest.getByRole('button', { name: 'Add signal' })).toBeEnabled();
    expect(deepest.getByRole('button', { name: 'Add group' })).toBeDisabled();
  });

  it('tests a saved policy against a chosen session and explains a client mismatch', async () => {
    let input: unknown;
    server.use(
      http.get(
        '/admin/realms/acme/continuous-verification/session-profiles',
        () => HttpResponse.json({ items: [{ sessionId: 's-1' }] }),
      ),
      http.post(`${path}/test`, async ({ request }) => {
        input = await request.json();
        return HttpResponse.json({
          matched: false,
          inScope: false,
          tree: { signal: 'device_posture', matched: true },
        });
      }),
    );
    const user = show([policy]);
    await user.click(
      await screen.findByRole('button', { name: 'Test policy' }),
    );
    const panel = within(screen.getByRole('group', { name: 'Test policy' }));
    await user.click(panel.getByLabelText('Use session signals'));
    const run = panel.getByRole('button', { name: 'Test policy' });
    expect(run).toBeDisabled();
    await user.type(panel.getByLabelText('Session ID'), 's-1');
    await user.click(run);
    expect(await panel.findByText(/different client/)).toBeInTheDocument();
    expect(panel.getByText('Matched')).toBeInTheDocument();
    expect(input).toEqual({ policyId: policy.id, sessionId: 's-1' });
  });

  it('shows test errors without saving', async () => {
    server.use(
      http.post(`${path}/test`, () => HttpResponse.json({}, { status: 400 })),
    );
    const user = show([policy]);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const panel = within(screen.getByRole('group', { name: 'Test policy' }));
    await user.click(panel.getByRole('button', { name: 'Test policy' }));
    expect(await panel.findByRole('alert')).toHaveTextContent('Could not test');
  });

  it('tests the edited client and conditions with Enter even if session suggestions fail', async () => {
    const writes: unknown[] = [];
    const tests: unknown[] = [];
    server.use(
      http.get(
        '/admin/realms/acme/continuous-verification/session-profiles',
        () => HttpResponse.json({}, { status: 500 }),
      ),
      http.put(`${path}/one`, async ({ request }) => {
        writes.push(await request.json());
        return HttpResponse.json(policy);
      }),
      http.post(`${path}/test`, async ({ request }) => {
        tests.push(await request.json());
        return HttpResponse.json({
          matched: true,
          inScope: true,
          tree: { signal: 'network_context', matched: true },
        });
      }),
    );
    const user = show([policy]);
    const edit = await screen.findByRole('button', { name: 'Edit' });
    await user.click(edit);
    await user.clear(screen.getByLabelText(/Client ID/));
    await user.selectOptions(
      screen.getByLabelText('Signal 1'),
      'network_context',
    );
    const panel = within(screen.getByRole('group', { name: 'Test policy' }));
    await user.click(panel.getByLabelText('Use session signals'));
    expect(await panel.findByRole('alert')).toHaveTextContent(
      /session suggestions/,
    );
    await user.type(panel.getByLabelText('Session ID'), 's-9{Enter}');
    expect(await panel.findByText('Policy matches')).toBeInTheDocument();
    expect(tests).toEqual([
      {
        conditions: { signal: 'network_context' },
        clientId: null,
        sessionId: 's-9',
      },
    ]);
    await user.selectOptions(
      screen.getByLabelText('Signal 1'),
      'impossible_travel',
    );
    expect(panel.queryByText('Policy matches')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(edit).toHaveFocus();
    expect(writes).toHaveLength(0);
  });

  it('labels the condition controls, warning and match results in Arabic', async () => {
    await setLanguage('ar');
    server.use(
      http.post(`${path}/test`, () =>
        HttpResponse.json({
          matched: true,
          inScope: true,
          tree: {
            operator: 'all',
            matched: true,
            children: [{ signal: 'network_context', matched: true }],
          },
        }),
      ),
    );
    const user = show([{ ...policy, neverMatches: true, conditions: {} }]);
    expect(
      await screen.findByText(/لا تتطابق هذه السياسة أبدًا/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إنشاء سياسة' }));
    await user.click(screen.getByRole('button', { name: 'إضافة إشارة' }));
    await user.selectOptions(
      screen.getByLabelText('الإشارة 1.1'),
      'network_context',
    );
    const panel = within(screen.getByRole('group', { name: 'اختبار السياسة' }));
    await user.click(panel.getByLabelText('سياق الشبكة'));
    await user.click(panel.getByRole('button', { name: 'اختبار السياسة' }));
    expect(await panel.findByText('السياسة مطابقة')).toBeInTheDocument();
    expect(panel.getAllByText('مطابق')).toHaveLength(2);
  });

  it('shows server validation on the edited field and keeps changes for retry', async () => {
    const user = show([policy]);
    server.use(
      http.put(
        `${path}/one`,
        () =>
          HttpResponse.json(
            {
              message: 'Choose a different client',
              errors: { clientId: 'is required' },
            },
            { status: 400 },
          ),
        { once: true },
      ),
      http.put(`${path}/one`, () => HttpResponse.json(policy)),
    );
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const client = screen.getByLabelText(/Client ID/);
    await user.type(client, '-new');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose a different client',
    );
    expect(client).toHaveFocus();
    expect(client).toHaveValue('app-new');
    expect(client).toHaveAccessibleDescription(/This field is required/);
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText('Risk policy updated.')).toBeInTheDocument();
  });

  it('locks only the toggled row and announces the change', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const writes: unknown[] = [];
    const rows = [{ ...policy }, { ...policy, id: 'two', name: 'Office' }];
    show(rows);
    server.use(
      http.patch(`${path}/one/toggle`, async ({ request }) => {
        writes.push(await request.json());
        await pending;
        rows[0].enabled = false;
        return HttpResponse.json(rows[0]);
      }),
    );
    const [first, second] = await screen.findAllByRole('button', {
      name: 'Enabled',
    });
    fireEvent.click(first);
    fireEvent.click(first);
    await waitFor(() => expect(first).toHaveAttribute('aria-busy', 'true'));
    expect(first).toBeDisabled();
    expect(second).toBeEnabled();
    finish();
    expect(
      await screen.findByText('Risk policy disabled.'),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Disabled' }),
    ).toBeEnabled();
    expect(writes).toEqual([{ enabled: false }]);
  });

  it('keeps a failed delete visible and closes a deleted policy preview on retry', async () => {
    const user = show([policy]);
    let attempts = 0;
    server.use(
      http.delete(`${path}/one`, () => {
        attempts++;
        return new HttpResponse(null, { status: attempts === 1 ? 500 : 204 });
      }),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Test policy' }),
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toContainElement(
      screen.getByRole('alert'),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('group', { name: 'Test policy' }),
      ).not.toBeInTheDocument(),
    );
    expect(await screen.findByText('Risk policy deleted.')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});
