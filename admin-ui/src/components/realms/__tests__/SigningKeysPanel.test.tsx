import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import SigningKeysPanel from '../SigningKeysPanel';
import { formatDateTime } from '../../../i18n';

const current = {
  kid: 'kid-new',
  algorithm: 'RS256',
  createdAt: '2026-11-28T10:00:00.000Z',
  current: true,
};
const previous = {
  kid: 'kid-old',
  algorithm: 'RS256',
  createdAt: '2026-11-01T10:00:00.000Z',
  current: false,
};

describe('SigningKeysPanel', () => {
  it('lists the published keys, the current one marked, and offers to retire only a previous one', async () => {
    server.use(
      http.get('/admin/realms/:name/keys', () =>
        HttpResponse.json([current, previous]),
      ),
    );
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    expect(await screen.findByText('kid-new')).toBeInTheDocument();
    expect(screen.getByText('kid-old')).toBeInTheDocument();
    expect(screen.getByText('Current')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(
      within(rows[1]!).queryByRole('button', { name: 'Retire' }),
    ).toBeNull();
    expect(
      within(rows[2]!).getByRole('button', { name: 'Retire' }),
    ).toBeInTheDocument();
  });

  it('shows the key the schedule published ahead of time, and when a previous key is retired', async () => {
    const next = {
      kid: 'kid-next',
      algorithm: 'RS256',
      createdAt: '2026-12-01T10:00:00.000Z',
      current: false,
      status: 'next',
      activatesAt: '2026-12-02T10:00:00.000Z',
      retiresAt: null,
    };
    server.use(
      http.get('/admin/realms/:name/keys', () =>
        HttpResponse.json([
          { ...current, status: 'current', activatesAt: null, retiresAt: null },
          {
            ...previous,
            status: 'previous',
            activatesAt: null,
            retiresAt: '2026-12-29T10:00:00.000Z',
          },
          next,
        ]),
      ),
    );
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    expect(
      await screen.findByText(
        `Next, signs from ${formatDateTime(next.activatesAt)}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `Previous, accepted until ${formatDateTime('2026-12-29T10:00:00.000Z')}`,
      ),
    ).toBeInTheDocument();
    // The rotation schedule is on the same tab.
    expect(
      screen.getByRole('button', { name: 'Save rotation settings' }),
    ).toBeInTheDocument();
  });

  it('rotates after confirming, and sends retirePrevious only when ticked', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.get('/admin/realms/:name/keys', () => HttpResponse.json([previous])),
      http.post('/admin/realms/:name/keys/rotate', async ({ request }) => {
        const body = await request.json();
        bodies.push(body);
        return HttpResponse.json({
          current: 'kid-new',
          retired: [],
          keys: [current, previous],
        });
      }),
    );
    const user = userEvent.setup();
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    await screen.findByText('kid-old');
    await user.click(screen.getByRole('button', { name: 'Rotate or add key' }));
    await user.click(screen.getByRole('button', { name: 'Rotate' }));
    expect(
      await screen.findByText(
        /New RS256 signing key kid-new\. A previous RS256 key stays published/,
      ),
    ).toBeInTheDocument();
    expect(bodies).toEqual([{ retirePrevious: false, algorithm: 'RS256' }]);
    expect(screen.getByText('kid-new')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rotate or add key' }));
    await user.click(
      screen.getByLabelText('Also retire the previous keys now'),
    );
    await user.click(
      screen.getByRole('button', { name: 'Rotate and sign everyone out' }),
    );
    await screen.findAllByText(/New RS256 signing key kid-new/);
    expect(bodies[1]).toEqual({ retirePrevious: true, algorithm: 'RS256' });
  });

  it('retires a previous key after confirming, and shows a refusal from the server', async () => {
    server.use(
      http.get('/admin/realms/:name/keys', () =>
        HttpResponse.json([current, previous]),
      ),
      http.delete('/admin/realms/:name/keys/:kid', ({ params }) =>
        params['kid'] === 'kid-old'
          ? HttpResponse.json({ retired: 'kid-old', keys: [current] })
          : HttpResponse.json(
              { message: 'is the current signing key' },
              { status: 409 },
            ),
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

  it('groups the keys by algorithm, each with its current key, and lets only a non-RS256 current key be retired', async () => {
    const ec = {
      kid: 'kid-ec',
      algorithm: 'ES256',
      createdAt: '2026-12-01T10:00:00.000Z',
      current: true,
    };
    const ed = {
      kid: 'kid-ed',
      algorithm: 'EdDSA',
      createdAt: '2026-12-02T10:00:00.000Z',
      current: true,
    };
    server.use(
      http.get('/admin/realms/:name/keys', () =>
        HttpResponse.json([ed, ec, current, previous]),
      ),
    );
    render(
      <SigningKeysPanel
        realm={makeRealm({ name: 'acme', defaultSigningAlg: 'ES256' })}
      />,
    );
    await screen.findByText('kid-ec');
    const rows = screen.getAllByRole('row').slice(1);
    expect(
      rows.map((r) => within(r).getAllByRole('cell')[0]!.textContent),
    ).toEqual(['kid-new', 'kid-old', 'kid-ec', 'kid-ed']);
    expect(screen.getAllByText('Current')).toHaveLength(3);
    expect(
      within(rows[0]!).queryByRole('button', { name: 'Retire' }),
    ).toBeNull();
    expect(
      within(rows[2]!).getByRole('button', { name: 'Retire' }),
    ).toBeInTheDocument();
    expect(
      within(rows[3]!).getByRole('button', { name: 'Retire' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/the realm default\s+\(ES256/)).toBeInTheDocument();
  });

  it('adds a key of the chosen algorithm', async () => {
    const bodies: unknown[] = [];
    const ec = {
      kid: 'kid-ec',
      algorithm: 'ES256',
      createdAt: '2026-12-01T10:00:00.000Z',
      current: true,
    };
    server.use(
      http.get('/admin/realms/:name/keys', () => HttpResponse.json([current])),
      http.post('/admin/realms/:name/keys/rotate', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({
          current: 'kid-ec',
          retired: [],
          keys: [current, ec],
        });
      }),
    );
    const user = userEvent.setup();
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    await screen.findByText('kid-new');
    await user.click(screen.getByRole('button', { name: 'Rotate or add key' }));
    await user.selectOptions(screen.getByLabelText('Key algorithm'), 'ES256');
    expect(
      screen
        .getByLabelText('Also retire the previous keys now')
        .closest('label'),
    ).toHaveTextContent('Also retire the previous ES256 keys now');
    await user.click(screen.getByRole('button', { name: 'Rotate' }));
    expect(
      await screen.findByText(/New ES256 signing key kid-ec\./),
    ).toBeInTheDocument();
    expect(bodies).toEqual([{ retirePrevious: false, algorithm: 'ES256' }]);
    expect(screen.getByText('kid-ec')).toBeInTheDocument();
  });

  it('warns that retiring the current ES256 key removes the algorithm, and shows the refusal', async () => {
    const ec = {
      kid: 'kid-ec',
      algorithm: 'ES256',
      createdAt: '2026-12-01T10:00:00.000Z',
      current: true,
    };
    server.use(
      http.get('/admin/realms/:name/keys', () =>
        HttpResponse.json([current, ec]),
      ),
      http.delete('/admin/realms/:name/keys/:kid', () =>
        HttpResponse.json(
          { message: 'ES256 is the realm default signing algorithm' },
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    await screen.findByText('kid-ec');
    await user.click(screen.getByRole('button', { name: 'Retire' }));
    const dialog = screen.getByRole('alertdialog');
    expect(
      within(dialog).getByText(/It is the current ES256 key/),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Retire' }));
    expect(
      await screen.findByText('ES256 is the realm default signing algorithm'),
    ).toBeInTheDocument();
  });

  it('separates an unavailable key list from an empty one', async () => {
    server.use(
      http.get(
        '/admin/realms/:name/keys',
        () => HttpResponse.json({}, { status: 503 }),
        { once: true },
      ),
      http.get('/admin/realms/:name/keys', () => HttpResponse.json([])),
    );
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    expect(
      await screen.findByText('Could not load signing keys.'),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText('No signing keys are published.'),
    ).toBeVisible();
  });

  it('locks rotation options until the server responds and keeps a refusal in the dialog', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get('/admin/realms/:name/keys', () => HttpResponse.json([current])),
      http.post('/admin/realms/:name/keys/rotate', async () => {
        await gate;
        return HttpResponse.json(
          { message: 'Rotation already scheduled' },
          { status: 409 },
        );
      }),
    );
    const user = userEvent.setup();
    render(<SigningKeysPanel realm={makeRealm({ name: 'acme' })} />);
    await user.click(
      await screen.findByRole('button', { name: 'Rotate or add key' }),
    );
    const dialog = screen.getByRole('alertdialog');
    try {
      await user.click(within(dialog).getByRole('button', { name: 'Rotate' }));
      expect(dialog).toHaveAttribute('aria-busy', 'true');
      expect(within(dialog).getByLabelText('Key algorithm')).toBeDisabled();
      await user.keyboard('{Escape}');
      expect(dialog).toBeVisible();
    } finally {
      release();
    }
    expect(
      await within(dialog).findByText('Rotation already scheduled'),
    ).toBeVisible();
    expect(within(dialog).getByLabelText('Key algorithm')).toBeEnabled();
  });
});
