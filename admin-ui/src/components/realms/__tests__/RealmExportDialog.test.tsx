import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import RealmExportDialog from '../RealmExportDialog';

describe('RealmExportDialog', () => {
  const onClose = vi.fn();
  const createObjectURL = vi.fn(() => 'blob:export');
  const revokeObjectURL = vi.fn();
  const realURL = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

  beforeEach(() => {
    onClose.mockReset();
    createObjectURL.mockClear();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  afterEach(() => {
    URL.createObjectURL = realURL.create;
    URL.revokeObjectURL = realURL.revoke;
    vi.restoreAllMocks();
  });

  const open = () =>
    render(<RealmExportDialog realmName="test-realm" open onClose={onClose} />);

  it('exports with users through GET by default, without credentials', async () => {
    let query = '';
    server.use(
      http.get('/admin/realms/test-realm/export', ({ request }) => {
        query = new URL(request.url).search;
        return HttpResponse.json({ version: 2 });
      }),
    );
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(query).toBe('?includeUsers=true');
    expect(createObjectURL).toHaveBeenCalled();
  });

  it('sends the passphrase in the POST body when credentials are included', async () => {
    let body: unknown;
    let url = '';
    server.use(
      http.post('/admin/realms/test-realm/export', async ({ request }) => {
        body = await request.json();
        url = request.url;
        return HttpResponse.json({ version: 2, credentials: {} });
      }),
    );
    const user = userEvent.setup();
    open();
    await user.click(
      screen.getByRole('checkbox', { name: /include user credentials/i }),
    );
    expect(screen.getByText(/guess the users/i)).toBeInTheDocument();
    await user.type(
      screen.getByLabelText('Passphrase'),
      'correct horse battery',
    );
    await user.type(
      screen.getByLabelText('Repeat passphrase'),
      'correct horse battery',
    );
    await user.click(screen.getByRole('button', { name: 'Export' }));

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(body).toEqual({
      includeUsers: true,
      includeSecrets: false,
      includeCredentials: true,
      passphrase: 'correct horse battery',
    });
    expect(url).not.toContain('correct');
  });

  it('refuses a short or mismatched passphrase before asking the server', async () => {
    let called = false;
    server.use(
      http.post('/admin/realms/test-realm/export', () => {
        called = true;
        return HttpResponse.json({});
      }),
    );
    const user = userEvent.setup();
    open();
    await user.click(
      screen.getByRole('checkbox', { name: /include user credentials/i }),
    );
    await user.type(screen.getByLabelText('Passphrase'), 'short');
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(
      await screen.findByText(/needs at least 12 characters/i),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Passphrase'), ' but longer now');
    await user.type(
      screen.getByLabelText('Repeat passphrase'),
      'something else',
    );
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByText(/do not match/i)).toBeInTheDocument();
    expect(called).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps an export refusal visible and allows retry without announcing the passphrase', async () => {
    server.use(
      http.post(
        '/admin/realms/test-realm/export',
        () =>
          HttpResponse.json({ message: 'Export unavailable' }, { status: 400 }),
        { once: true },
      ),
      http.post('/admin/realms/test-realm/export', () =>
        HttpResponse.json({ version: 2 }),
      ),
    );
    const user = userEvent.setup();
    open();
    await user.click(
      screen.getByRole('checkbox', { name: /include user credentials/i }),
    );
    await user.type(screen.getByLabelText('Passphrase'), 'example phrase');
    await user.type(
      screen.getByLabelText('Repeat passphrase'),
      'example phrase',
    );
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByText('Export unavailable')).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByText('Realm download started.')).toBeVisible();
    expect(screen.getByLabelText('Passphrase')).toHaveValue('');
    for (const notice of document.querySelectorAll(
      '[aria-live], [role="alert"], [role="status"]',
    )) {
      expect(notice).not.toHaveTextContent('example phrase');
    }
  });
});
