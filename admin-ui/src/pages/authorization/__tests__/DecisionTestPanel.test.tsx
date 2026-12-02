import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import DecisionTestPanel from '../DecisionTestPanel';

describe('DecisionTestPanel', () => {
  it('asks for a decision about the user and shows it with the subject', async () => {
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post('/admin/realms/:name/policies/decide', async ({ request, params }) => {
        expect(params['name']).toBe('acme');
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          decision: 'PERMIT',
          policies: ['policy-1'],
          subject: { username: 'alice', roles: ['editor'] },
        });
      }),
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

  it('shows the error when the user is not found', async () => {
    server.use(
      http.post('/admin/realms/:name/policies/decide', () =>
        HttpResponse.json({ message: "No enabled user 'bob' in realm" }, { status: 404 }),
      ),
    );
    const user = userEvent.setup();
    render(<DecisionTestPanel realm="acme" />);

    await user.type(screen.getByLabelText(/^user$/i), 'bob');
    await user.type(screen.getByLabelText(/^action$/i), 'read');
    await user.click(screen.getByRole('button', { name: /decide/i }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
