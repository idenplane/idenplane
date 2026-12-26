import { describe, it, expect, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { clearCredentials, setCredentials } from '../../../api/client';
import SetupWizardRoute from '../SetupWizardRoute';
import App from '../../../App';
import { returnPath } from '../../LoginPage';

function status(overrides: Record<string, unknown> = {}) {
  return {
    isFirstRun: false,
    wizardCompleted: false,
    wizardSkipped: false,
    currentStep: 0,
    totalSteps: 6,
    steps: [],
    ...overrides,
  };
}

function mockStatus(body: Record<string, unknown>, code = 200) {
  server.use(
    http.get('/setup-wizard/status', () =>
      HttpResponse.json(body, { status: code }),
    ),
  );
}

const draft = {
  currentStep: 5,
  completed: false,
  skipped: false,
  adminUsername: 'realm-owner',
  adminEmail: 'owner@example.com',
  realmName: 'acme',
  realmDisplayName: 'Acme Inc.',
  clientId: 'web-app',
  redirectUris: [
    'https://app.example/callback',
    'http://localhost:5173/callback',
  ],
  smtpConfig: {
    host: 'smtp.example.com',
    port: 465,
    secure: true,
    user: 'sender',
    password: '••••••',
    from: 'mail@example.com',
  },
  sdkGenerated: true,
};

function resume(currentStep = 5) {
  mockStatus(status({ currentStep }));
  server.use(
    http.get('/setup-wizard/state', () =>
      HttpResponse.json({ ...draft, currentStep }),
    ),
  );
  return render(<SetupWizardRoute />);
}

afterEach(() => {
  clearCredentials();
});

describe('SetupWizardRoute', () => {
  it('says setup is already complete and links to the console instead of the form', async () => {
    mockStatus(status({ wizardCompleted: true, currentStep: 6 }));
    render(<SetupWizardRoute />);

    expect(
      await screen.findByText('Setup is already complete'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /go to the admin console/i }),
    ).toHaveAttribute('href', '/console');
    expect(
      screen.queryByText('Idenplane Setup Wizard'),
    ).not.toBeInTheDocument();
  });

  it('treats a skipped wizard as complete too', async () => {
    mockStatus(status({ wizardSkipped: true }));
    render(<SetupWizardRoute />);

    expect(
      await screen.findByText('Setup is already complete'),
    ).toBeInTheDocument();
    expect(screen.getByText(/was skipped/i)).toBeInTheDocument();
    expect(
      screen.queryByText('Idenplane Setup Wizard'),
    ).not.toBeInTheDocument();
  });

  it('retries a failed status check before opening a saved draft', async () => {
    mockStatus({}, 503);
    render(<SetupWizardRoute />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByRole('main')).toBeNull();
    mockStatus(status());
    server.use(
      http.get('/setup-wizard/state', () =>
        HttpResponse.json({ ...draft, currentStep: 1 }),
      ),
    );
    fireEvent.click(retry);
    expect(await screen.findByLabelText('Realm Name')).toHaveValue(
      draft.realmName,
    );
  });

  it('focuses the rejected field and keeps the edited draft in place', async () => {
    server.use(
      http.post('/setup-wizard/realm-settings', () =>
        HttpResponse.json({ message: 'name is required' }, { status: 400 }),
      ),
    );
    resume(1);
    const field = await screen.findByLabelText('Realm Name');
    fireEvent.change(field, { target: { value: 'edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription('This field is required');
    expect(field).toHaveValue('edited');
  });

  it('shows the wizard while setup is open', async () => {
    mockStatus(status());
    server.use(
      http.get('/setup-wizard/state', () =>
        HttpResponse.json({ currentStep: 0 }),
      ),
    );
    render(<SetupWizardRoute />);

    expect(
      await screen.findByText('Idenplane Setup Wizard'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Setup is already complete'),
    ).not.toBeInTheDocument();
  });

  it('explains that a super-admin is required on 403', async () => {
    mockStatus({ statusCode: 403, message: 'Forbidden' }, 403);
    render(<SetupWizardRoute />);

    expect(await screen.findByText('Super-admin required')).toBeInTheDocument();
    expect(
      screen.queryByText('Idenplane Setup Wizard'),
    ).not.toBeInTheDocument();
  });
});

describe('saved setup', () => {
  it('reviews the new realm and public client without testing master credentials', async () => {
    resume();
    const main = await screen.findByRole('main');
    expect(
      within(main).queryByRole('button', { name: /test sign in/i }),
    ).toBeNull();
    expect(main.querySelector('input[type="password"]')).toBeNull();
    expect(main).toHaveTextContent(draft.adminUsername);
    expect(main).toHaveTextContent(draft.realmName);
    expect(main).toHaveTextContent(draft.clientId);
    expect(main).toHaveTextContent(draft.redirectUris[1]);
    expect(main).toHaveTextContent(/PKCE/);
    expect(main).not.toHaveTextContent(draft.smtpConfig.password);
  });

  it('has exactly one Finish control, which calls complete once and links back to the console', async () => {
    let calls = 0;
    const pending = Promise.withResolvers<void>();
    server.use(
      http.post('/setup-wizard/complete', async () => {
        calls += 1;
        await pending.promise;
        return HttpResponse.json({
          success: true,
          realmName: 'created-realm',
          adminUsername: 'owner',
        });
      }),
    );
    resume();
    const finish = await screen.findAllByRole('button', {
      name: /finish setup|complete setup/i,
    });
    expect(finish).toHaveLength(1);
    expect(
      screen.queryByRole('link', { name: /sign in to the new realm/i }),
    ).toBeNull();
    fireEvent.click(finish[0]);
    await waitFor(() => expect(finish[0]).toBeDisabled());
    fireEvent.click(finish[0]);
    expect(screen.getByRole('button', { name: 'Reset wizard' })).toBeDisabled();
    expect(
      screen.queryByRole('link', { name: /sign in to the new realm/i }),
    ).toBeNull();
    pending.resolve();
    expect(
      await screen.findByRole('link', { name: /go to the admin console/i }),
    ).toHaveAttribute('href', '/console');
    expect(
      screen.getByRole('link', { name: /sign in to the new realm/i }),
    ).toHaveAttribute('href', '/realms/created-realm/account');
    expect(screen.getByText('owner')).toBeInTheDocument();
    expect(screen.getByText('created-realm')).toBeInTheDocument();
    expect(calls).toBe(1);
  });

  it('does not announce completion for a failed result in a successful response', async () => {
    server.use(
      http.post('/setup-wizard/complete', () =>
        HttpResponse.json({ success: false }),
      ),
    );
    resume();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Finish Setup' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not save the change/i,
    );
    expect(screen.getByRole('main')).toHaveTextContent(draft.clientId);
  });

  it('keeps review open on failure without offering a sign-in', async () => {
    server.use(
      http.post('/setup-wizard/complete', () =>
        HttpResponse.json({ message: 'Realm already exists' }, { status: 409 }),
      ),
    );
    resume();
    fireEvent.click(
      await screen.findByRole('button', { name: /finish setup/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Realm already exists',
    );
    expect(screen.queryByRole('link', { name: /sign in/i })).toBeNull();
    expect(screen.getByRole('main')).toHaveTextContent(draft.realmName);
  });

  it('returns from an old incomplete draft to the missing client form', async () => {
    mockStatus(status({ currentStep: 5 }));
    server.use(
      http.get('/setup-wizard/state', () =>
        HttpResponse.json({ ...draft, clientId: null, redirectUris: [] }),
      ),
    );
    render(<SetupWizardRoute />);
    expect(await screen.findByLabelText('Client ID')).toHaveValue('');
    expect(screen.queryByRole('button', { name: /finish setup/i })).toBeNull();
  });

  it('does not open a draft closed between the status and state requests', async () => {
    mockStatus(status({ currentStep: 1 }));
    server.use(
      http.get('/setup-wizard/state', () =>
        HttpResponse.json({ ...draft, skipped: true }),
      ),
    );
    render(<SetupWizardRoute />);
    expect(
      await screen.findByText('Setup is already complete'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('main')).toBeNull();
  });

  it('reloads the last saved answers and step from the server on a new visit', async () => {
    let saved = { ...draft, currentStep: 1 };
    mockStatus(status({ currentStep: 1 }));
    server.use(
      http.get('/setup-wizard/state', () => HttpResponse.json(saved)),
      http.post('/setup-wizard/realm-settings', async ({ request }) => {
        const { name, displayName } = (await request.json()) as {
          name: string;
          displayName: string;
        };
        saved = {
          ...saved,
          currentStep: 2,
          realmName: name,
          realmDisplayName: displayName,
        };
        return HttpResponse.json(saved);
      }),
    );
    const first = render(<SetupWizardRoute />);
    fireEvent.change(await screen.findByLabelText('Realm Name'), {
      target: { value: 'new-realm' },
    });
    fireEvent.change(screen.getByLabelText('Display Name'), {
      target: { value: 'New Realm' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));
    await screen.findByLabelText('SMTP Host');
    first.unmount();

    render(<SetupWizardRoute />);
    expect(await screen.findByLabelText('SMTP Host')).toHaveValue(
      draft.smtpConfig.host,
    );
    fireEvent.click(screen.getByRole('button', { name: /previous step/i }));
    expect(screen.getByLabelText('Realm Name')).toHaveValue('new-realm');
    expect(screen.getByLabelText('Display Name')).toHaveValue('New Realm');
  });

  it('keeps invalid callback URLs out of the draft and error text', async () => {
    let saves = 0;
    server.use(
      http.post('/setup-wizard/client', () => {
        saves += 1;
        return HttpResponse.json(draft);
      }),
    );
    resume(3);
    const uris = await screen.findByLabelText('Redirect URIs');
    for (const url of [
      'https://owner:private@example.org/cb',
      'https://app.example/*',
      'https://app.example/cb#fragment',
      'https:example.org',
    ]) {
      fireEvent.change(uris, { target: { value: url } });
      fireEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));
      expect(screen.getByRole('alert')).not.toHaveTextContent(url);
    }
    expect(saves).toBe(0);
  });

  it('uses the saved password only when the account is unchanged', async () => {
    resume(0);
    expect(await screen.findByLabelText('Password')).toHaveValue('');
    const user = screen.getByLabelText('Username');
    const save = screen.getByRole('button', { name: 'Save & Continue' });
    fireEvent.change(user, { target: { value: 'different' } });
    fireEvent.click(save);
    expect(screen.queryByLabelText('Realm Name')).toBeNull();
    fireEvent.change(user, { target: { value: draft.adminUsername } });
    fireEvent.click(save);
    expect(screen.getByLabelText('Realm Name')).toHaveValue(draft.realmName);
  });

  it('saves SMTP edits before testing and confirms discarding saved settings', async () => {
    const calls: string[] = [];
    let mail: unknown;
    server.use(
      http.post('/setup-wizard/smtp-config', async ({ request }) => {
        calls.push('save');
        mail = await request.json();
        return HttpResponse.json({
          ...draft,
          smtpConfig: mail,
          currentStep: 3,
        });
      }),
      http.post('/setup-wizard/smtp/test', () => {
        calls.push('test');
        return HttpResponse.json({ success: true });
      }),
      http.post('/setup-wizard/smtp/skip', () => {
        calls.push('skip');
        return HttpResponse.json({
          ...draft,
          smtpConfig: null,
          currentStep: 3,
        });
      }),
    );
    resume(2);
    fireEvent.change(await screen.findByLabelText('Sender Email'), {
      target: { value: 'sender@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Recipient'), {
      target: { value: 'recipient@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Test' }));
    expect(
      await screen.findByText(/test email sent successfully/i),
    ).toBeInTheDocument();
    expect(mail).toMatchObject({
      from: 'sender@example.com',
      password: draft.smtpConfig.password,
    });
    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }));
    expect(calls).toEqual(['save', 'test']);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: /discard email settings/i,
      }),
    );
    expect(await screen.findByLabelText('Client ID')).toBeInTheDocument();
    expect(calls).toEqual(['save', 'test', 'skip']);
  });

  it('requires replacing or clearing a saved password before sending it to another mail server', async () => {
    resume(2);
    fireEvent.change(await screen.findByLabelText('SMTP Host'), {
      target: { value: 'other.example.com' },
    });
    fireEvent.change(screen.getByLabelText('Recipient'), {
      target: { value: 'recipient@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send Test' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/re-enter or clear/i);
    fireEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/re-enter or clear/i);
    expect(screen.queryByLabelText('Client ID')).toBeNull();
  });

  it('validates, saves, and advances through all six steps in order without an admin login request', async () => {
    const calls: string[] = [];
    let loginCalls = 0;
    const empty = {
      currentStep: 0,
      completed: false,
      skipped: false,
      smtpConfig: null,
      redirectUris: [],
    };
    mockStatus(status({ isFirstRun: true }));
    server.use(
      http.get('/setup-wizard/state', () => HttpResponse.json(empty)),
      http.post('/admin/auth/login', () => {
        loginCalls++;
        return HttpResponse.error();
      }),
      http.post('/setup-wizard/*', async ({ request }) => {
        const path = new URL(request.url).pathname.replace(
          '/setup-wizard/',
          '',
        );
        calls.push(path);
        if (path === 'complete')
          return HttpResponse.json({
            success: true,
            realmName: draft.realmName,
            adminUsername: draft.adminUsername,
          });
        if (path === 'client') {
          const client = (await request.json()) as {
            clientId: string;
            redirectUris: string[];
          };
          return HttpResponse.json({
            ...draft,
            ...client,
            currentStep: 4,
            smtpConfig: null,
          });
        }
        return HttpResponse.json({
          ...draft,
          currentStep: calls.length,
          smtpConfig: null,
        });
      }),
    );
    render(<SetupWizardRoute />);
    const save = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));
    const enter = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    await screen.findByLabelText('Username');
    save();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    fireEvent.click(screen.getByRole('button', { name: /go to step 6/i }));
    expect(screen.getByLabelText('Username')).toBeInTheDocument();
    enter('Username', draft.adminUsername);
    enter('Email', draft.adminEmail);
    enter('Password', 'MissingDigits!');
    enter('Confirm Password', 'MissingDigits!');
    fireEvent.click(screen.getByRole('checkbox'));
    save();
    expect(screen.getByRole('alert')).toHaveTextContent(/too weak/i);
    expect(calls).toEqual([]);
    enter('Password', 'Example-Pass1');
    enter('Confirm Password', 'Example-Pass1');
    enter('Username', '<owner>');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent(/angle brackets/i);
    enter('Username', draft.adminUsername);
    save();
    await screen.findByLabelText('Realm Name');
    enter('Realm Name', 'Master');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent(/reserved/i);
    enter('Realm Name', draft.realmName);
    save();
    fireEvent.click(
      await screen.findByRole('button', { name: /skip for now/i }),
    );
    await screen.findByLabelText('Client ID');
    enter('Client ID', draft.clientId);
    enter('Redirect URIs', 'invalid');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent(/invalid uri/i);
    enter('Redirect URIs', draft.redirectUris.join('\n'));
    save();
    expect(
      await screen.findByText(/import \{ IdenplaneClient \}/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /finish setup/i }),
    );
    await screen.findByRole('link', { name: /sign in to the new realm/i });
    expect(calls).toEqual([
      'admin-account',
      'realm-settings',
      'smtp/skip',
      'client',
      'sdk-generated',
      'complete',
    ]);
    expect(loginCalls).toBe(0);
  });

  it('keeps edited answers when reset fails and clears unsaved input when it succeeds', async () => {
    let attempts = 0;
    server.use(
      http.post('/setup-wizard/reset', () =>
        ++attempts === 1
          ? HttpResponse.json({ message: 'Reset failed' }, { status: 409 })
          : HttpResponse.json({ currentStep: 0, skipped: false }),
      ),
    );
    resume(0);
    const confirmReset = () =>
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Reset wizard',
        }),
      );
    fireEvent.change(await screen.findByLabelText('Username'), {
      target: { value: 'edited' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reset wizard' }));
    confirmReset();
    expect(
      await within(screen.getByRole('alertdialog')).findByRole('alert'),
    ).toHaveTextContent(/conflicts with existing data/i);
    expect(screen.getByLabelText('Username')).toHaveValue('edited');
    confirmReset();
    await waitFor(() =>
      expect(screen.getByLabelText('Username')).toHaveValue(''),
    );
  });

  it('keeps copying the SDK example local when clipboard access fails', async () => {
    resume(4);
    const copy = await screen.findByRole('button', { name: /copy code/i });
    fireEvent.click(copy);
    expect(await screen.findByRole('alert')).toHaveTextContent(/copy manually/);
    expect(copy).toBeEnabled();
    expect(screen.getByRole('main')).toHaveTextContent('idenplane-sdk');
  });

  it('restores the SDK example and each form on Back without an admin password', async () => {
    resume(4);
    const main = await screen.findByRole('main');
    expect(main).toHaveTextContent('idenplane-sdk');
    expect(main).toHaveTextContent(draft.clientId);
    expect(main).toHaveTextContent(draft.redirectUris[0]);
    expect(main).toHaveTextContent(draft.realmName);
    expect(main).not.toHaveTextContent(
      /clientSecret|client_secret|console.log|master/,
    );
    const back = () =>
      fireEvent.click(screen.getByRole('button', { name: /previous step/i }));
    back();
    expect(screen.getByLabelText('Client ID')).toHaveValue(draft.clientId);
    expect(screen.getByLabelText('Redirect URIs')).toHaveValue(
      draft.redirectUris.join('\n'),
    );
    back();
    expect(screen.getByLabelText('SMTP Host')).toHaveValue(
      draft.smtpConfig.host,
    );
    expect(screen.getByLabelText('Password')).toHaveValue(
      draft.smtpConfig.password,
    );
    expect(screen.getByLabelText('Use SSL/TLS')).toBeChecked();
    back();
    expect(screen.getByLabelText('Realm Name')).toHaveValue(draft.realmName);
    expect(screen.getByLabelText('Display Name')).toHaveValue(
      draft.realmDisplayName,
    );
    back();
    expect(screen.getByLabelText('Username')).toHaveValue(draft.adminUsername);
    expect(screen.getByLabelText('Email')).toHaveValue(draft.adminEmail);
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it.each(['Reset wizard', 'Skip wizard'])(
    'confirms %s and only applies it on success',
    async (label) => {
      const action = label.startsWith('Reset') ? 'reset' : 'skip';
      let calls = 0;
      server.use(
        http.post(`/setup-wizard/${action}`, () => {
          calls += 1;
          return HttpResponse.json({
            currentStep: 0,
            skipped: action === 'skip',
          });
        }),
      );
      resume(1);
      const button = await screen.findByRole('button', { name: label });
      fireEvent.click(button);
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Cancel',
        }),
      );
      expect(calls).toBe(0);
      expect(screen.getByLabelText('Realm Name')).toHaveValue(draft.realmName);
      fireEvent.click(button);
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: label,
        }),
      );
      if (action === 'reset') {
        expect(await screen.findByLabelText('Username')).toHaveValue('');
      } else {
        expect(
          await screen.findByRole('link', { name: /go to the admin console/i }),
        ).toBeInTheDocument();
        expect(screen.queryByRole('main')).toBeNull();
      }
      expect(calls).toBe(1);
    },
  );
});

describe('/console/setup routing', () => {
  function mockAnonymousSession() {
    server.use(
      http.get(
        '/admin/auth/refresh',
        () => new HttpResponse(null, { status: 401 }),
      ),
      http.get('/admin/auth/demo-info', () =>
        HttpResponse.json({ demo: false }),
      ),
    );
  }

  it('asks for the admin login first', async () => {
    mockAnonymousSession();
    let statusCalls = 0;
    server.use(
      http.get('/setup-wizard/status', () => {
        statusCalls += 1;
        return HttpResponse.json(status());
      }),
    );

    render(<App />, { initialUrl: '/console/setup' });

    expect(
      await screen.findByText(/sign in with your admin credentials/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Idenplane Setup Wizard'),
    ).not.toBeInTheDocument();
    expect(statusCalls).toBe(0);
  });

  it('sends the old /setup path through the login too', async () => {
    mockAnonymousSession();
    render(<App />, { initialUrl: '/setup' });

    expect(
      await screen.findByText(/sign in with your admin credentials/i),
    ).toBeInTheDocument();
  });

  it('shows the wizard page once signed in', async () => {
    mockAnonymousSession();
    mockStatus(status({ wizardCompleted: true }));
    setCredentials({ apiKey: 'test-key' });

    render(<App />, { initialUrl: '/console/setup' });

    expect(
      await screen.findByText('Setup is already complete'),
    ).toBeInTheDocument();
  });
});

describe('returnPath after login', () => {
  it.each([
    [{ from: '/console/setup' }, '/console/setup'],
    [{ from: '/console/realms/acme' }, '/console/realms/acme'],
    [undefined, '/console'],
    [null, '/console'],
    [{ from: 42 }, '/console'],
    [{ from: '/console/login' }, '/console'],
    [{ from: 'https://evil.example/console/' }, '/console'],
    [{ from: '//evil.example/console/' }, '/console'],
    [{ from: '/console//evil.example' }, '/console'],
    [{ from: '/console/\\evil.example' }, '/console'],
    [{ from: '/elsewhere' }, '/console'],
  ])('%j -> %s', (state, expected) => {
    expect(returnPath(state)).toBe(expected);
  });
});
