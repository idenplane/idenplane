import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { renderWithProviders } from '../../../test/utils';
import OrganizationSsoCard from '../OrganizationSsoCard';
import type { Organization } from '../../../api/organizations';

const ORG = '/admin/realms/test-realm/organizations/acme';

const org: Organization = {
  id: 'org-1',
  realmId: 'realm-1',
  slug: 'acme',
  name: 'Acme',
  displayName: null,
  description: null,
  enabled: true,
  logoUrl: null,
  primaryColor: null,
  requireMfa: false,
  verifiedDomains: ['acme.example'],
  ssoRedirectByEmailDomain: false,
  autoAssignMembers: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

function mockApi(connections: unknown[] = []) {
  server.use(
    http.get(`${ORG}/sso-connections`, () => HttpResponse.json(connections)),
    http.get('/admin/realms/test-realm/identity-providers', () =>
      HttpResponse.json([
        {
          alias: 'acme-okta',
          displayName: 'Acme Okta',
          providerType: 'oidc',
          enabled: true,
        },
        {
          alias: 'acme-adfs',
          displayName: null,
          providerType: 'saml',
          enabled: true,
        },
      ]),
    ),
  );
}

function renderCard(over: Partial<Organization> = {}) {
  renderWithProviders(
    <OrganizationSsoCard
      realmName="test-realm"
      slug="acme"
      org={{ ...org, ...over }}
      canWrite
    />,
  );
}

describe('OrganizationSsoCard', () => {
  it('shows the verified domains and the linked identity providers', async () => {
    mockApi([
      {
        id: 'sso-1',
        organizationId: 'org-1',
        type: 'oidc',
        name: 'Acme Okta',
        enabled: true,
        identityProviderAlias: 'acme-okta',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ]);
    renderCard();
    expect(
      screen.getByRole('list', { name: 'Verified domains' }),
    ).toHaveTextContent('acme.example');
    expect(await screen.findByText('acme-okta')).toBeInTheDocument();
  });

  it('saves home-realm discovery and automatic membership', async () => {
    mockApi();
    let sent: unknown;
    server.use(
      http.put(ORG, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ ...org, ...(sent as object) });
      }),
    );
    renderCard();

    fireEvent.click(
      screen.getByLabelText(/redirect to sso when the email domain matches/i),
    );
    fireEvent.click(
      screen.getByLabelText(/add users as members automatically/i),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /save single sign-on/i }),
    );

    await waitFor(() =>
      expect(sent).toEqual({
        ssoRedirectByEmailDomain: true,
        autoAssignMembers: true,
      }),
    );
  });

  it('warns that nothing is redirected without a linked identity provider', async () => {
    mockApi();
    renderCard({ ssoRedirectByEmailDomain: true });
    expect(await screen.findByRole('note')).toHaveTextContent(
      /nothing is redirected/i,
    );
  });

  it('links an identity provider as an SSO connection of its type', async () => {
    mockApi();
    let sent: unknown;
    server.use(
      http.post(`${ORG}/sso-connections`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ id: 'sso-2' }, { status: 201 });
      }),
    );
    renderCard();

    const select = await screen.findByLabelText(/link an identity provider/i);
    await screen.findByRole('option', { name: 'acme-adfs' });
    fireEvent.change(select, { target: { value: 'acme-adfs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));

    await waitFor(() =>
      expect(sent).toEqual({
        type: 'saml',
        name: 'acme-adfs',
        config: {},
        identityProviderAlias: 'acme-adfs',
      }),
    );
  });
});

const connection = {
  id: 'sso-1',
  name: 'Main',
  type: 'oidc',
  enabled: true,
  identityProviderAlias: 'acme-okta',
  config: { clientSecret: '••••••', issuer: 'https://issuer.example' },
};

describe('organization domain verification', () => {
  const challenge = {
    domain: 'other.example',
    txtRecord: '_idenplane-challenge.other.example',
    txtValue: 'idenplane-domain-verification=example',
  };
  it('copies each part of the record, retains it on a DNS failure and verifies the issued domain on retry', async () => {
    mockApi();
    const requests: unknown[] = [];
    server.use(
      http.post(`${ORG}/verify-domain/initiate`, async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json(challenge, { status: 201 });
      }),
      http.post(`${ORG}/verify-domain`, async ({ request }) => {
        requests.push(await request.json());
        return requests.length === 2
          ? HttpResponse.json(
              { message: 'DNS lookup failed.' },
              { status: 400 },
            )
          : HttpResponse.json({ domain: challenge.domain, verified: true });
      }),
    );
    const user = userEvent.setup();
    renderCard();
    await user.type(screen.getByLabelText('Email domain'), 'Other.example ');
    await user.click(
      screen.getByRole('button', { name: 'Start verification' }),
    );
    expect(await screen.findByLabelText('TXT record name')).toHaveValue(
      challenge.txtRecord,
    );
    expect(screen.getByLabelText('TXT record value')).toHaveValue(
      challenge.txtValue,
    );
    await user.click(
      screen.getByRole('button', { name: 'Copy TXT record name' }),
    );
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(challenge.txtRecord),
    );
    await user.click(
      screen.getByRole('button', { name: 'Copy TXT record value' }),
    );
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(challenge.txtValue),
    );
    const verify = screen.getByRole('button', { name: 'Verify domain' });
    await user.click(verify);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'DNS lookup failed.',
    );
    expect(screen.getByLabelText('TXT record value')).toHaveValue(
      challenge.txtValue,
    );
    await user.click(verify);
    expect(await screen.findByText('Domain verified.')).toBeVisible();
    expect(screen.queryByLabelText('TXT record value')).not.toBeInTheDocument();
    expect(requests).toEqual([
      { domain: 'Other.example' },
      { domain: 'other.example' },
      { domain: 'other.example' },
    ]);
  });

  it('keeps the record selectable when copying fails and clears it on cancel', async () => {
    mockApi();
    server.use(
      http.post(`${ORG}/verify-domain/initiate`, () =>
        HttpResponse.json(challenge),
      ),
    );
    const user = userEvent.setup();
    const copy = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockRejectedValueOnce(new Error('Denied'));
    renderCard();
    await user.type(screen.getByLabelText('Email domain'), challenge.domain);
    await user.click(
      screen.getByRole('button', { name: 'Start verification' }),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Copy TXT record value' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /copy it manually/i,
    );
    expect(screen.getByLabelText('TXT record value')).toHaveValue(
      challenge.txtValue,
    );
    copy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('TXT record value')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Email domain')).toHaveValue(challenge.domain);
  });

  it('shows Arabic verification actions with left-to-right DNS values', async () => {
    await setLanguage('ar');
    try {
      mockApi();
      server.use(
        http.post(`${ORG}/verify-domain/initiate`, () =>
          HttpResponse.json(challenge),
        ),
      );
      renderCard();
      fireEvent.change(screen.getByLabelText('نطاق البريد الإلكتروني'), {
        target: { value: challenge.domain },
      });
      fireEvent.click(screen.getByRole('button', { name: 'بدء التحقق' }));
      expect(await screen.findByLabelText('قيمة سجل TXT')).toHaveAttribute(
        'dir',
        'ltr',
      );
      expect(
        screen.getByRole('button', { name: 'نسخ قيمة سجل TXT' }),
      ).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'التحقق من النطاق' }),
      ).toBeVisible();
    } finally {
      resetI18nForTests();
    }
  });

  it('prevents duplicate starts, focuses an invalid domain, and reports already verified domains', async () => {
    mockApi();
    let count = 0;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    server.use(
      http.post(`${ORG}/verify-domain/initiate`, async () => {
        count++;
        await pending;
        return HttpResponse.json(
          { message: ['domain must be a valid domain name'] },
          { status: 400 },
        );
      }),
    );
    renderCard();
    const input = screen.getByLabelText('Email domain');
    const start = screen.getByRole('button', { name: 'Start verification' });
    fireEvent.change(input, { target: { value: 'ACME.example' } });
    expect(start).toBeDisabled();
    expect(screen.getByText(/already verified/)).toBeVisible();
    fireEvent.change(input, { target: { value: 'bad' } });
    fireEvent.submit(start.closest('form')!);
    fireEvent.submit(start.closest('form')!);
    await waitFor(() => expect(start).toHaveAttribute('aria-busy', 'true'));
    expect(start).toBeDisabled();
    finish();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'domain must be a valid domain name',
    );
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription();
    expect(count).toBe(1);
  });
});

describe('organization SSO connection editing', () => {
  it('keeps the existing link when renaming during a provider list failure', async () => {
    mockApi([connection]);
    let saved: unknown;
    server.use(
      http.get('/admin/realms/test-realm/identity-providers', () =>
        HttpResponse.json({}, { status: 503 }),
      ),
      http.put(`${ORG}/sso-connections/sso-1`, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json({ ...connection, name: 'Renamed' });
      }),
    );
    const user = userEvent.setup();
    renderCard();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the identity providers.',
    );
    await user.click(
      await screen.findByRole('button', { name: 'Edit connection Main' }),
    );
    const provider = screen.getByLabelText('Identity provider');
    expect(provider).toBeDisabled();
    expect(provider).toHaveValue(connection.identityProviderAlias);
    const name = screen.getByLabelText('Connection name');
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(screen.getByRole('button', { name: 'Save connection' }));
    expect(await screen.findByText('SSO connection updated.')).toBeVisible();
    expect(saved).toEqual({ name: 'Renamed', enabled: true });
  });

  it('warns about a disabled provider and keeps rejected toggles on their own row', async () => {
    mockApi([connection]);
    server.use(
      http.get('/admin/realms/test-realm/identity-providers', () =>
        HttpResponse.json([
          { alias: 'acme-okta', enabled: false, providerType: 'oidc' },
        ]),
      ),
      http.put(`${ORG}/sso-connections/sso-1`, () =>
        HttpResponse.json(
          { message: 'Cannot update this connection.' },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderCard({ ssoRedirectByEmailDomain: true });
    expect(await screen.findByRole('note')).toHaveTextContent(
      /nothing is redirected/i,
    );
    const toggle = screen.getByRole('checkbox', { name: 'Enable Main' });
    await user.click(toggle);
    expect(
      await within(toggle.closest('tr')!).findByRole('alert'),
    ).toHaveTextContent('Cannot update this connection.');
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
  });

  it('loads, renames, disables and relinks a connection without overwriting its stored configuration', async () => {
    mockApi([connection]);
    let saved: unknown;
    server.use(
      http.get(`${ORG}/sso-connections`, () =>
        HttpResponse.json([{ ...connection, ...(saved as object) }]),
      ),
      http.put(`${ORG}/sso-connections/sso-1`, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json({ ...connection, ...(saved as object) });
      }),
    );
    const user = userEvent.setup();
    renderCard();
    await user.click(
      await screen.findByRole('button', { name: 'Edit connection Main' }),
    );
    const form = within(
      await screen.findByRole('form', { name: 'Edit connection Main' }),
    );
    const name = form.getByLabelText('Connection name');
    expect(name).toHaveValue('Main');
    expect(form.getByRole('combobox')).toHaveValue('acme-okta');
    await user.clear(name);
    await user.type(name, 'Backup');
    await user.selectOptions(form.getByRole('combobox'), 'acme-adfs');
    await user.click(form.getByRole('checkbox'));
    await user.click(form.getByRole('button', { name: 'Save connection' }));
    expect(await screen.findByText('SSO connection updated.')).toBeVisible();
    expect(saved).toEqual({
      name: 'Backup',
      enabled: false,
      identityProviderAlias: 'acme-adfs',
    });
    expect(
      screen.queryByRole('form', { name: 'Edit connection Main' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Enable Backup' }),
    ).not.toBeChecked();
    await user.click(
      screen.getByRole('button', { name: 'Edit connection Backup' }),
    );
    expect(screen.getByLabelText('Identity provider')).toHaveValue('acme-adfs');
  });

  it('retains failed edits, drops cancelled drafts, and unlinks explicitly', async () => {
    mockApi([connection]);
    const requests: unknown[] = [];
    server.use(
      http.put(`${ORG}/sso-connections/sso-1`, async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json(
          { message: 'Connection unavailable.' },
          { status: 409 },
        );
      }),
    );
    const user = userEvent.setup();
    renderCard();
    await user.click(
      await screen.findByRole('button', { name: 'Edit connection Main' }),
    );
    await user.selectOptions(
      await screen.findByLabelText('Identity provider'),
      '',
    );
    await user.click(screen.getByRole('button', { name: 'Save connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Connection unavailable.',
    );
    expect(screen.getByLabelText('Identity provider')).toHaveValue('');
    expect(requests).toEqual([
      { name: 'Main', enabled: true, identityProviderAlias: null },
    ]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(
      screen.getByRole('button', { name: 'Edit connection Main' }),
    );
    expect(screen.getByLabelText('Identity provider')).toHaveValue('acme-okta');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('warns about portal management before relinking and keeps a refused removal in its dialog', async () => {
    mockApi([{ ...connection, managedIdentityProvider: true }]);
    let deletes = 0;
    server.use(
      http.delete(`${ORG}/sso-connections/sso-1`, () => {
        deletes++;
        return HttpResponse.json({ message: 'In use' }, { status: 409 });
      }),
    );
    const user = userEvent.setup();
    renderCard();
    await user.click(
      await screen.findByRole('button', { name: 'Edit connection Main' }),
    );
    await user.selectOptions(
      await screen.findByLabelText('Identity provider'),
      '',
    );
    await user.click(screen.getByRole('button', { name: 'Save connection' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent(/ends management/);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/also deletes/);
    expect(deletes).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await within(screen.getByRole('alertdialog')).findByRole('alert'),
    ).toBeVisible();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('In use');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('In use');
    expect(deletes).toBe(1);
  });

  it('keeps the verification state and connections visible without write controls for readers', async () => {
    mockApi([connection]);
    renderWithProviders(
      <OrganizationSsoCard
        realmName="test-realm"
        slug="acme"
        org={org}
        canWrite={false}
      />,
    );
    expect(await screen.findByText('Main')).toBeVisible();
    expect(screen.getByText('acme.example')).toBeVisible();
    expect(
      screen.getByRole('checkbox', { name: 'Enable Main' }),
    ).toBeDisabled();
    expect(
      screen.queryByRole('button', {
        name: /Start verification|Edit connection|Link|Remove/,
      }),
    ).not.toBeInTheDocument();
  });
});
