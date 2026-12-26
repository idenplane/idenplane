import { describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../test/utils';
import RealmDetailPage from '../RealmDetailPage';

function renderPage(realm = 'test-realm') {
  return render(<RealmDetailPage />, {
    initialUrl: `/console/realms/${realm}`,
    routePattern: '/console/realms/:name',
  });
}

describe('RealmDetailPage', () => {
  it('renders the realm name heading', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { name: 'test-realm' }),
    ).toBeInTheDocument();
  });

  it('renders all 9 tab buttons', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'test-realm' });
    for (const label of [
      'General',
      'Tokens',
      'Email',
      'SMS',
      'Security',
      'Events',
      'Theme',
      'Magic Link',
      'Locale',
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
  });

  it('shows the General tab content by default', async () => {
    renderPage();
    expect(await screen.findByText('General Settings')).toBeInTheDocument();
  });

  it('switches to the Tokens tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(screen.getByRole('button', { name: 'Tokens' }));
    expect(await screen.findByText('Token Lifespans')).toBeInTheDocument();
  });

  it('switches to the Security tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(screen.getByRole('button', { name: 'Security' }));
    expect(await screen.findByText('Password Policy')).toBeInTheDocument();
  });

  it('switches to the Events tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(screen.getByRole('button', { name: 'Events' }));
    expect(await screen.findByText('Event Configuration')).toBeInTheDocument();
  });

  it('switches to the Theme tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(screen.getByRole('button', { name: 'Theme' }));
    expect(await screen.findByText('Theme Settings')).toBeInTheDocument();
  });

  it('switches to the Magic Link tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(screen.getByRole('button', { name: 'Magic Link' }));
    expect(await screen.findByText('Magic Link Settings')).toBeInTheDocument();
  });

  it('switches to the Locale tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(screen.getByRole('button', { name: 'Locale' }));
    expect(
      await screen.findByText('Locale & Internationalization'),
    ).toBeInTheDocument();
  });

  it('switches to the Client registration tab', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(
      screen.getByRole('button', { name: 'Client registration' }),
    );
    expect(
      await screen.findByText('Dynamic Client Registration'),
    ).toBeInTheDocument();
  });

  it('opens the delete confirmation dialog', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('General Settings');
    await user.click(screen.getByRole('button', { name: 'Delete Realm' }));
    expect(await screen.findByText(/is irreversible/i)).toBeInTheDocument();
  });
  it('offers retry after a transient error, then shows a real 404', async () => {
    server.use(
      http.get(
        '/admin/realms/test-realm',
        () => HttpResponse.json({}, { status: 503 }),
        { once: true },
      ),
      http.get('/admin/realms/test-realm', () =>
        HttpResponse.json({}, { status: 404 }),
      ),
    );
    renderPage();
    expect(await screen.findByText('Failed to load the realm.')).toBeVisible();
    expect(screen.queryByText('Realm not found.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Realm not found.')).toBeVisible();
  });

  it('keeps refusal in the confirmation and announces deletion on retry', async () => {
    server.use(
      http.delete(
        '/admin/realms/test-realm',
        () =>
          HttpResponse.json(
            { message: 'Realm has active clients' },
            { status: 409 },
          ),
        { once: true },
      ),
      http.delete(
        '/admin/realms/test-realm',
        () => new HttpResponse(null, { status: 204 }),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Delete Realm' }),
    );
    const dialog = within(screen.getByRole('alertdialog'));
    const confirm = dialog.getByRole('button', { name: 'Confirm' });
    await user.click(confirm);
    expect(await dialog.findByText('Realm has active clients')).toBeVisible();
    await user.click(confirm);
    expect(await screen.findByText('Realm deleted.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
