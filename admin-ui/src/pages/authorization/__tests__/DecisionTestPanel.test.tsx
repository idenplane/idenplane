import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import DecisionTestPanel from '../DecisionTestPanel';

describe('DecisionTestPanel', () => {
  it('asks for a decision about the user and shows it with the subject', async () => {
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post(
        '/admin/realms/:name/policies/decide',
        async ({ request, params }) => {
          expect(params['name']).toBe('acme');
          sent = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({
            decision: 'PERMIT',
            policies: ['policy-1'],
            subject: { username: 'alice', roles: ['editor'] },
          });
        },
      ),
    );
    const user = userEvent.setup();
    render(<DecisionTestPanel realm="acme" />);

    await user.type(screen.getByLabelText(/^user$/i), 'alice');
    await user.type(screen.getByLabelText(/^action$/i), 'read');
    await user.type(screen.getByLabelText(/resource type/i), 'document');
    await user.click(screen.getByRole('button', { name: /decide/i }));

    expect(await screen.findByTestId('decision')).toHaveTextContent('PERMIT');
    expect(screen.getByText(/by policy-1/)).toBeInTheDocument();
    await waitFor(() =>
      expect(sent).toEqual({
        user: 'alice',
        action: 'read',
        resource: { type: 'document' },
      }),
    );
  });

  it('sends advanced resource and environment context and displays the server reason outside live announcements', async () => {
    let body: unknown;
    server.use(
      http.post('/admin/realms/:name/policies/decide', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          decision: 'DENY',
          reason: 'Explicit DENY by policy "block"',
          policies: ['p1'],
          subject: { attributes: { private: 'local-only' } },
        });
      }),
    );
    const user = userEvent.setup();
    render(<DecisionTestPanel realm="acme" />);
    await user.type(screen.getByLabelText('User'), 'alice');
    await user.type(screen.getByLabelText('Action'), 'read');
    await user.type(screen.getByLabelText(/as client/i), 'api');
    await user.click(screen.getByText('Advanced context'));
    await user.type(screen.getByLabelText(/resource owner/i), 'u1');
    await user.type(screen.getByLabelText('IP address'), '203.0.113.20');
    await user.type(
      screen.getByLabelText(/time \(iso/i),
      '2026-04-13T10:15:00Z',
    );
    fireEvent.change(screen.getByLabelText(/resource attributes/i), {
      target: { value: '{"rank":2}' },
    });
    fireEvent.change(screen.getByLabelText(/environment attributes/i), {
      target: { value: '{"mobile":true}' },
    });
    await user.click(screen.getByRole('button', { name: 'Decide' }));
    expect(
      await screen.findByText('Explicit DENY by policy "block"'),
    ).toBeVisible();
    expect(screen.getByTestId('decision')).toHaveTextContent('DENY');
    expect(body).toEqual({
      user: 'alice',
      clientId: 'api',
      action: 'read',
      resource: { ownerId: 'u1', attributes: { rank: 2 } },
      environment: {
        ip: '203.0.113.20',
        time: '2026-04-13T10:15:00Z',
        attributes: { mobile: true },
      },
    });
    expect(
      screen
        .getByText(/local-only/)
        .closest('[role="status"],[role="alert"],[aria-live]'),
    ).toBeNull();
    await user.clear(screen.getByLabelText('User'));
    expect(screen.queryByTestId('decision')).toBeNull();
  });

  it('evaluates the whole realm with an invented subject and only the supported context', async () => {
    const requests: unknown[] = [];
    server.use(
      http.post('/admin/realms/acme/policies/evaluate', async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json(
          {
            decision: 'ALLOW',
            reason: 'Permitted by policy "read"',
            matchedPolicies: [{ policyId: 'p1', matched: true }],
            evaluatedCount: 1,
          },
          { status: 201 },
        );
      }),
    );
    const user = userEvent.setup();
    render(<DecisionTestPanel realm="acme" />);
    await user.click(screen.getByText('Advanced context'));
    fireEvent.change(screen.getByLabelText(/environment attributes/i), {
      target: { value: '{"channel":"web"}' },
    });
    await user.type(screen.getByLabelText('User'), 'alice');
    await user.click(screen.getByLabelText('Hypothetical subject'));
    expect(screen.queryByLabelText(/environment attributes/i)).toBeNull();
    const subject = {
      userId: 'user-1',
      roles: ['reader'],
      groups: ['staff'],
      attributes: { dept: 'engineering' },
    };
    fireEvent.change(screen.getByLabelText('Subject (JSON)'), {
      target: { value: JSON.stringify(subject) },
    });
    await user.type(screen.getByLabelText('Action'), 'read');
    await user.type(screen.getByLabelText(/as client/i), 'api');
    await user.type(screen.getByLabelText(/resource id/i), 'doc');
    await user.type(screen.getByLabelText('IP address'), '203.0.113.7');
    await user.click(
      screen.getByRole('button', { name: 'Evaluate all policies' }),
    );
    expect(await screen.findByText('Permitted by policy "read"')).toBeVisible();
    expect(screen.getByTestId('decision')).toHaveTextContent('ALLOW');
    expect(requests).toEqual([
      {
        subject,
        action: 'read',
        clientId: 'api',
        resource: { id: 'doc' },
        environment: { ip: '203.0.113.7' },
      },
    ]);
    await user.click(screen.getByLabelText('Stored user'));
    expect(screen.queryByTestId('decision')).toBeNull();
  });

  it('focuses invalid context and prevents submission even after collapsing it', async () => {
    let calls = 0;
    server.use(
      http.post('/admin/realms/:name/policies/decide', () => {
        calls++;
        return HttpResponse.json({});
      }),
    );
    const user = userEvent.setup();
    render(<DecisionTestPanel realm="acme" />);
    await user.type(screen.getByLabelText('User'), 'alice');
    await user.type(screen.getByLabelText('Action'), 'read');
    await user.click(screen.getByText('Advanced context'));
    const resource = screen.getByLabelText(/resource attributes/i);
    fireEvent.change(resource, { target: { value: '[]' } });
    fireEvent.change(screen.getByLabelText(/environment attributes/i), {
      target: { value: 'bad' },
    });
    await user.click(screen.getByText('Advanced context'));
    await user.click(screen.getByRole('button', { name: 'Decide' }));
    expect(resource).toHaveFocus();
    expect(resource).toHaveAccessibleDescription('Must be a JSON object.');
    expect(screen.getByText('Invalid JSON.')).toBeVisible();
    expect(calls).toBe(0);
  });

  it('rejects a non-object subject before evaluation and clears the result after editing', async () => {
    let calls = 0;
    server.use(
      http.post('/admin/realms/acme/policies/evaluate', () => {
        calls++;
        return HttpResponse.json({
          decision: 'DENY',
          reason: 'No matching policy — default deny',
          matchedPolicies: [],
          evaluatedCount: 0,
        });
      }),
    );
    const user = userEvent.setup();
    render(<DecisionTestPanel realm="acme" />);
    await user.click(screen.getByLabelText('Hypothetical subject'));
    const subject = screen.getByLabelText('Subject (JSON)');
    const submit = screen.getByRole('button', {
      name: 'Evaluate all policies',
    });
    await user.type(screen.getByLabelText('Action'), 'read');
    fireEvent.change(subject, { target: { value: 'null' } });
    await user.click(submit);
    expect(subject).toHaveFocus();
    expect(calls).toBe(0);
    fireEvent.change(subject, { target: { value: '{}' } });
    await user.click(submit);
    expect(
      await screen.findByText('No matching policy — default deny'),
    ).toBeVisible();
    expect(screen.getByTestId('decision')).toHaveTextContent('DENY');
    fireEvent.change(subject, { target: { value: '{"userId":"test"}' } });
    expect(screen.queryByTestId('decision')).toBeNull();
  });

  it('shows the error when the user is not found', async () => {
    server.use(
      http.post('/admin/realms/:name/policies/decide', () =>
        HttpResponse.json(
          { message: "No enabled user 'bob' in realm" },
          { status: 404 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(<DecisionTestPanel realm="acme" />);

    await user.type(screen.getByLabelText(/^user$/i), 'bob');
    await user.type(screen.getByLabelText(/^action$/i), 'read');
    await user.click(screen.getByRole('button', { name: /decide/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "No enabled user 'bob' in realm",
    );
  });
});
