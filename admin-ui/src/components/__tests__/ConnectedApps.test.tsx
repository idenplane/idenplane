import { expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../../test/utils';
import { server } from '../../test/mocks/server';
import ConnectedApps from '../ConnectedApps';

it.each([
  [false, '/admin/auth/connected-apps', 'Revoke'],
  [true, '/admin/mcp/connections', 'Remove app'],
] as const)('confirms before revoking from %s server-wide view', async (all, path, button) => {
  const user = userEvent.setup();
  let removed = false;
  const app = {
    clientId: 'assistant',
    name: 'Example app',
    userId: '1',
    username: 'alice',
    redirectHost: 'claude.ai',
    scope: 'idenplane-mcp:read',
    consentedAt: '2026-01-10T12:00:00Z',
    lastUsed: null,
  };
  server.use(
    http.get(path, () => HttpResponse.json(removed ? [] : [app])),
    http.delete(`${path}/assistant`, () => {
      removed = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  render(<ConnectedApps username="alice" all={all} />);
  expect(await screen.findByText('claude.ai')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: button }));
  expect(removed).toBe(false);
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent(all ? 'every admin' : 'your account');
  await user.click(within(dialog).getByRole('button', { name: button }));
  expect(await screen.findByText('No connected AI apps.')).toBeInTheDocument();
});
