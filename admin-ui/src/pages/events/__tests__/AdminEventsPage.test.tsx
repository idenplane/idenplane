import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import AdminEventsPage from '../AdminEventsPage';

const at = {
  initialUrl: '/console/realms/acme/admin-events',
  routePattern: '/console/realms/:name/admin-events',
};

describe('AdminEventsPage integrity check', () => {
  it('verifies the audit trail and says it is intact', async () => {
    const user = userEvent.setup();
    render(<AdminEventsPage />, at);
    await user.click(
      await screen.findByRole('button', { name: 'Verify integrity' }),
    );
    expect(
      await screen.findByText(
        /Audit trail intact: 1 event\(s\) verified up to #1\./,
      ),
    ).toBeInTheDocument();
  });

  it('names the first broken event', async () => {
    server.use(
      http.get('/admin/realms/:name/admin-events/verify', () =>
        HttpResponse.json({
          ok: false,
          checked: 41,
          pending: 0,
          anchor: { seq: 0, hash: '0'.repeat(64) },
          head: { seq: 50, hash: 'b'.repeat(64) },
          firstBreak: {
            seq: 42,
            id: 'evt-42',
            createdAt: '2026-11-30T09:00:00.000Z',
            reason: 'modified',
            message:
              'The row was changed after it was recorded: its hash does not match its content.',
          },
          verifiedAt: '2026-12-01T10:00:00.000Z',
        }),
      ),
    );
    const user = userEvent.setup();
    render(<AdminEventsPage />, at);
    await user.click(
      await screen.findByRole('button', { name: 'Verify integrity' }),
    );
    expect(
      await screen.findByText(/Audit trail broken at event #42/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/The row was changed after it was recorded/),
    ).toBeInTheDocument();
    expect(screen.getByText('evt-42')).toBeInTheDocument();
  });
});
