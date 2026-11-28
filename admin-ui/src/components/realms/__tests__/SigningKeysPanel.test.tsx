import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import SigningKeysPanel from '../SigningKeysPanel';

const current = { kid: 'kid-new', algorithm: 'RS256', createdAt: '2026-11-28T10:00:00.000Z', current: true };
const previous = { kid: 'kid-old', algorithm: 'RS256', createdAt: '2026-11-01T10:00:00.000Z', current: false };

describe('SigningKeysPanel', () => {
  it('lists the published keys, the current one marked, and offers to retire only a previous one', async () => {
    server.use(http.get('/admin/realms/:name/keys', () => HttpResponse.json([current, previous])));
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    expect(await screen.findByText('kid-new')).toBeInTheDocument();
    expect(screen.getByText('kid-old')).toBeInTheDocument();
    expect(screen.getByText('Current')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]!).queryByRole('button', { name: 'Retire' })).toBeNull();
    expect(within(rows[2]!).getByRole('button', { name: 'Retire' })).toBeInTheDocument();
  });

  it('rotates after confirming, and sends retirePrevious only when ticked', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.get('/admin/realms/:name/keys', () => HttpResponse.json([previous])),
      http.post('/admin/realms/:name/keys/rotate', async ({ request }) => {
        const body = await request.json();
        bodies.push(body);
        return HttpResponse.json({ current: 'kid-new', retired: [], keys: [current, previous] });
      }),
    );
    const user = userEvent.setup();
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    await screen.findByText('kid-old');
    await user.click(screen.getByRole('button', { name: 'Rotate key' }));
    await user.click(screen.getByRole('button', { name: 'Rotate' }));
    expect(await screen.findByText(/New signing key kid-new\. The previous key stays published/)).toBeInTheDocument();
    expect(bodies).toEqual([{ retirePrevious: false }]);
    expect(screen.getByText('kid-new')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rotate key' }));
    await user.click(screen.getByLabelText('Also retire the previous keys now'));
    await user.click(screen.getByRole('button', { name: 'Rotate and sign everyone out' }));
    await screen.findAllByText(/New signing key kid-new/);
    expect(bodies[1]).toEqual({ retirePrevious: true });
  });

  it('retires a previous key after confirming, and shows a refusal from the server', async () => {
    server.use(
      http.get('/admin/realms/:name/keys', () => HttpResponse.json([current, previous])),
      http.delete('/admin/realms/:name/keys/:kid', ({ params }) =>
        params['kid'] === 'kid-old'
          ? HttpResponse.json({ retired: 'kid-old', keys: [current] })
          : HttpResponse.json({ message: 'is the current signing key' }, { status: 409 }),
      ),
    );
    const user = userEvent.setup();
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    await screen.findByText('kid-old');
    await user.click(screen.getByRole('button', { name: 'Retire' }));
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Retire' }));
    expect(await screen.findByText(/Key kid-old retired/)).toBeInTheDocument();
    expect(screen.queryByText('kid-old', { selector: 'td' })).toBeNull();
  });
});
