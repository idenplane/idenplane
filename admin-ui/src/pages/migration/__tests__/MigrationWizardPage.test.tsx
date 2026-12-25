import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import MigrationWizardPage from '../MigrationWizardPage';

function renderPage(realm = 'test-realm') {
  return render(<MigrationWizardPage />, {
    initialUrl: `/console/realms/${realm}/migration`,
    routePattern: '/console/realms/:name/migration',
  });
}

function makeJsonFile(content: unknown, name = 'export.json') {
  return new File([JSON.stringify(content)], name, {
    type: 'application/json',
  });
}

describe('MigrationWizardPage', () => {
  it('renders the page heading and starts on the source-selection step', () => {
    renderPage();
    expect(
      screen.getByRole('heading', { name: /migration wizard/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/where are you migrating from/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^next$/i })).toBeDisabled();
  });

  it('requires a source to be selected before continuing', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Keycloak'));
    expect(screen.getByRole('button', { name: /^next$/i })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /^next$/i }));
    expect(
      screen.getByText(/upload your keycloak export/i),
    ).toBeInTheDocument();
  });

  it('parses a valid JSON file and enables the preview button', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Auth0'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));

    const file = makeJsonFile({ users: [{ user_id: 'u1' }] });
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(input, file);

    expect(await screen.findByText(/export.json loaded/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /preview import/i }),
    ).toBeEnabled();
  });

  it('shows an error for an invalid JSON file', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Keycloak'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));

    const badFile = new File(['not json'], 'bad.json', {
      type: 'application/json',
    });
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(input, badFile);

    expect(await screen.findByText(/not valid json/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /preview import/i }),
    ).toBeDisabled();
  });

  it('runs a dry-run preview then a real import through the full flow', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Keycloak'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));

    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(input, makeJsonFile({ users: [] }));
    await user.click(screen.getByRole('button', { name: /preview import/i }));

    expect(
      await screen.findByText(/nothing has been imported yet/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/2 created/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^run import$/i }));
    expect(screen.getByText(/run this import for real/i)).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /^yes, run import$/i }),
    );

    expect(await screen.findByText(/import complete/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /import another file/i }),
    ).toBeInTheDocument();
  });

  it('cancels the confirmation dialog without running the import', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Keycloak'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(input, makeJsonFile({ users: [] }));
    await user.click(screen.getByRole('button', { name: /preview import/i }));
    await screen.findByText(/nothing has been imported yet/i);

    await user.click(screen.getByRole('button', { name: /^run import$/i }));
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));

    expect(
      screen.queryByText(/run this import for real/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/nothing has been imported yet/i),
    ).toBeInTheDocument();
  });

  it('lets you download the completed migration report', async () => {
    const user = userEvent.setup();
    // Patch only these two methods (jsdom doesn't implement them) rather than
    // stubbing the whole URL global — replacing URL itself breaks `new URL()`,
    // which MSW's request matching relies on for every subsequent test.
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => 'blob:mock-url');
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    try {
      renderPage();

      await user.click(screen.getByText('Keycloak'));
      await user.click(screen.getByRole('button', { name: /^next$/i }));
      const input = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      await user.upload(input, makeJsonFile({ users: [] }));
      await user.click(screen.getByRole('button', { name: /preview import/i }));
      await screen.findByText(/nothing has been imported yet/i);
      await user.click(screen.getByRole('button', { name: /^run import$/i }));
      await user.click(
        screen.getByRole('button', { name: /^yes, run import$/i }),
      );
      await screen.findByText(/import complete/i);

      await user.click(
        screen.getByRole('button', { name: /download report/i }),
      );

      expect(await screen.findByText('Report download started.')).toBeVisible();
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
    } finally {
      click.mockRestore();
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });

  it('shows warnings and errors from the migration report', async () => {
    server.use(
      http.post('/admin/migration/:source', () =>
        HttpResponse.json({
          source: 'auth0',
          dryRun: true,
          startedAt: '2026-01-01T00:00:00.000Z',
          completedAt: '2026-01-01T00:00:01.000Z',
          summary: { users: { created: 1, skipped: 0, failed: 1 } },
          errors: [{ entity: 'user', name: 'bob', error: 'No email' }],
          warnings: [
            { entity: 'organizations', message: '1 organization skipped' },
          ],
        }),
      ),
    );

    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Auth0'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(input, makeJsonFile({ users: [] }));
    await user.click(screen.getByRole('button', { name: /preview import/i }));

    expect(
      await screen.findByText(/1 organization skipped/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/No email/i)).toBeInTheDocument();
  });

  it('shows an error message when the API call fails', async () => {
    server.use(
      http.post('/admin/migration/:source', () =>
        HttpResponse.json({ message: 'Realm does not exist' }, { status: 400 }),
      ),
    );

    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Keycloak'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(input, makeJsonFile({ users: [] }));
    await user.click(screen.getByRole('button', { name: /preview import/i }));

    expect(
      await screen.findByText(/realm does not exist/i),
    ).toBeInTheDocument();
  });

  it('allows going back a step', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Zitadel'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));
    expect(screen.getByText(/upload your zitadel export/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^back$/i }));
    expect(
      screen.getByText(/where are you migrating from/i),
    ).toBeInTheDocument();
  });

  it('offers Authentik as a source and can preview an import from it', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByText('Authentik'));
    await user.click(screen.getByRole('button', { name: /^next$/i }));
    expect(
      screen.getByText(/upload your authentik export/i),
    ).toBeInTheDocument();

    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    await user.upload(input, makeJsonFile({ users: [] }));
    await user.click(screen.getByRole('button', { name: /preview import/i }));

    expect(
      await screen.findByText(/nothing has been imported yet/i),
    ).toBeInTheDocument();
  });
  it.each([true, false])(
    'uses the same Authentik membership choice (%s) for preview and import',
    async (enabled) => {
      const requests: unknown[] = [];
      server.use(
        http.post('/admin/migration/authentik', async ({ request }) => {
          requests.push(await request.json());
          return HttpResponse.json({
            summary: { users: { created: 0, skipped: 0, failed: 1 } },
            errors: [
              { entity: 'user', name: 'alice', error: 'Skipped record' },
            ],
            warnings: [],
          });
        }),
      );
      const user = userEvent.setup();
      renderPage();
      await user.click(screen.getByText('Authentik'));
      await user.click(screen.getByRole('button', { name: 'Next' }));
      const option = screen.getByRole('checkbox', {
        name: /group memberships/i,
      });
      expect(option).not.toBeChecked();
      expect(option).toHaveAccessibleDescription(
        /matching username.*new roles/i,
      );
      if (enabled) await user.click(option);
      await user.upload(
        screen.getByLabelText('Export file'),
        makeJsonFile({ users: [] }),
      );
      await screen.findByText(/export.json loaded/i);
      await user.click(screen.getByRole('button', { name: /preview import/i }));
      await user.click(
        await screen.findByRole('button', { name: 'Run Import' }),
      );
      if (enabled)
        expect(
          within(screen.getByRole('alertdialog')).getByText(
            /matching username/i,
          ),
        ).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Yes, Run Import' }));
      expect(
        await screen.findByText(/finished with warnings or errors/i),
      ).toBeVisible();
      expect(requests).toEqual(
        [true, false].map((dryRun) => ({
          data: { users: [] },
          targetRealm: 'test-realm',
          dryRun,
          ...(enabled ? { addMembershipsToExistingUsers: true } : {}),
        })),
      );
    },
  );

  it('locks execution and keeps the report and server refusal available for a retry', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let attempts = 0;
    server.use(
      http.post('/admin/migration/keycloak', async ({ request }) => {
        const payload = (await request.json()) as { dryRun: boolean };
        if (!payload.dryRun && ++attempts === 1) {
          await gate;
          return HttpResponse.json(
            { message: 'Target realm is disabled' },
            { status: 400 },
          );
        }
        return HttpResponse.json({ summary: {}, errors: [], warnings: [] });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByText('Keycloak'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.upload(
      screen.getByLabelText('Export file'),
      makeJsonFile({ users: [] }),
    );
    await screen.findByText(/export.json loaded/i);
    await user.click(screen.getByRole('button', { name: /preview import/i }));
    await user.click(await screen.findByRole('button', { name: 'Run Import' }));
    const dialog = screen.getByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', {
      name: 'Yes, Run Import',
    });
    try {
      await user.click(confirm);
      expect(confirm).toBeDisabled();
      await user.keyboard('{Escape}');
      expect(dialog).toBeVisible();
    } finally {
      release();
    }
    expect(
      await within(dialog).findByText('Target realm is disabled'),
    ).toBeVisible();
    expect(
      screen.getByText(/nothing has been imported yet/i),
    ).toBeInTheDocument();
    await user.click(confirm);
    expect(await screen.findByText('Import complete')).toBeVisible();
    expect(attempts).toBe(2);
  });

  it('drops the file and membership option when changing sources', async () => {
    let sent: unknown;
    server.use(
      http.post('/admin/migration/auth0', async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ summary: {}, warnings: [], errors: [] });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByText('Authentik'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('checkbox'));
    await user.upload(
      screen.getByLabelText('Export file'),
      makeJsonFile({ groups: [] }),
    );
    await screen.findByText(/export.json loaded/i);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByText('Auth0'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(
      screen.getByRole('button', { name: /preview import/i }),
    ).toBeDisabled();
    await user.upload(
      screen.getByLabelText('Export file'),
      makeJsonFile({ users: [] }),
    );
    await screen.findByText(/export.json loaded/i);
    await user.click(screen.getByRole('button', { name: /preview import/i }));
    await screen.findByText(/nothing has been imported yet/i);
    expect(sent).toEqual({
      data: { users: [] },
      targetRealm: 'test-realm',
      dryRun: true,
    });
  });
});
