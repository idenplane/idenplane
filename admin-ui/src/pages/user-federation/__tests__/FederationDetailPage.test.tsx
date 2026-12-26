import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { mockMe, SignedIn } from '../../../test/signedIn';
import { formatDateTime, setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import FederationDetailPage from '../FederationDetailPage';
import type { UserFederation } from '../../../types';

const BASE = '/admin/realms/:name/user-federation/:id';

function makeFederation(
  overrides: Partial<UserFederation> = {},
): UserFederation {
  return {
    id: 'fed-1',
    realmId: 'realm-1',
    name: 'corp-ldap',
    providerType: 'ldap',
    enabled: true,
    priority: 0,
    connectionUrl: 'ldap://ldap.example.test:389',
    bindDn: 'cn=sync,dc=example,dc=test',
    bindCredential: '••••••',
    startTls: false,
    connectionTimeout: 5000,
    usersDn: 'ou=people,dc=example,dc=test',
    userObjectClass: 'inetOrgPerson',
    usernameLdapAttr: 'uid',
    rdnLdapAttr: 'uid',
    uuidLdapAttr: 'entryUUID',
    searchFilter: null,
    syncMode: 'full',
    syncPeriod: 3600,
    lastSyncAt: '2026-12-20T10:00:00.000Z',
    lastSuccessfulSyncAt: '2026-12-20T09:58:00.000Z',
    lastSyncStatus:
      'Full sync: 2 added, 1 updated, 1 disabled, 0 skipped, 0 failed (3 in LDAP)',
    lastSyncOk: true,
    importEnabled: true,
    editMode: 'READ_ONLY',
    removeMissing: 'disable',
    pageSize: 500,
    mappers: [
      {
        id: 'm-1',
        federationId: 'fed-1',
        name: 'email',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'mail',
        userAttribute: 'email',
        config: {},
        createdAt: '2026-12-20T10:00:00.000Z',
      },
      {
        id: 'm-2',
        federationId: 'fed-1',
        name: 'groups',
        mapperType: 'group-ldap-mapper',
        ldapAttribute: 'member',
        userAttribute: '',
        config: { groupsDn: 'ou=groups,dc=example,dc=test' },
        createdAt: '2026-12-20T10:00:00.000Z',
      },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...overrides,
  };
}

function renderDetail() {
  return render(<FederationDetailPage />, {
    initialUrl: '/console/realms/test-realm/user-federation/fed-1',
    routePattern: '/console/realms/:name/user-federation/:id',
  });
}

describe('FederationDetailPage', () => {
  let federation: UserFederation;
  let saved: Record<string, unknown> | null;

  afterEach(() => resetI18nForTests());

  beforeEach(() => {
    federation = makeFederation();
    saved = null;
    server.use(
      http.get(BASE, () => HttpResponse.json(federation)),
      http.put(BASE, async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(federation);
      }),
    );
  });

  it('shows the last sync time and result', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    expect(screen.getByText('Succeeded')).toBeInTheDocument();
    expect(
      screen.getByText(/2 added, 1 updated, 1 disabled/),
    ).toBeInTheDocument();
  });

  it('shows a failed attempt alongside the previous successful sync', async () => {
    federation = makeFederation({
      lastSuccessfulSyncAt: '2026-12-18T08:30:00.000Z',
      lastSyncOk: false,
      lastSyncStatus: 'LDAP bind failed: Invalid Credentials',
    });
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(
      screen.getByText(
        `Last attempt: ${formatDateTime(federation.lastSyncAt!)}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `Last successful sync: ${formatDateTime(federation.lastSuccessfulSyncAt!)}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('LDAP bind failed: Invalid Credentials'),
    ).toBeInTheDocument();
  });

  it('shows both timestamps in Arabic', async () => {
    await setLanguage('ar');
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    expect(
      screen.getByText(`آخر محاولة: ${formatDateTime(federation.lastSyncAt!)}`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `آخر مزامنة ناجحة: ${formatDateTime(federation.lastSuccessfulSyncAt!)}`,
      ),
    ).toBeInTheDocument();
  });

  it('shows when the first attempt failed', async () => {
    federation = makeFederation({
      lastSyncOk: false,
      lastSyncStatus: 'LDAP bind failed',
      lastSuccessfulSyncAt: null,
    });
    renderDetail();
    expect(
      await screen.findByText('Last successful sync: Never'),
    ).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('keeps the empty state until the first attempt', async () => {
    federation = makeFederation({
      lastSyncAt: null,
      lastSyncOk: null,
      lastSyncStatus: null,
      lastSuccessfulSyncAt: null,
    });
    renderDetail();
    expect(await screen.findByText('Never synced.')).toBeInTheDocument();
    expect(screen.queryByText(/Last successful sync/)).not.toBeInTheDocument();
  });

  it('sends null to clear the LDAP search filter', async () => {
    federation = makeFederation({ searchFilter: '(mail=*)' });
    const user = userEvent.setup();
    renderDetail();
    await user.clear(
      await screen.findByLabelText('Search Filter', { exact: true }),
    );
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toMatchObject({ searchFilter: null }));
  });

  it('offers the server’s sync modes and saves the sync settings', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });

    const mode = screen.getByLabelText('Scheduled Sync');
    expect(
      Array.from((mode as HTMLSelectElement).options).map((o) => o.value),
    ).toEqual(['on_demand', 'full', 'changed']);
    await user.selectOptions(mode, 'changed');
    await user.selectOptions(
      screen.getByLabelText('Users Removed from LDAP'),
      'ignore',
    );
    const pageSize = screen.getByLabelText('Search Page Size');
    await user.clear(pageSize);
    await user.type(pageSize, '200');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({
      syncMode: 'changed',
      removeMissing: 'ignore',
      pageSize: 200,
    });
    expect(saved).toHaveProperty('editMode', 'READ_ONLY');
  });

  it('switches the provider to writable and warns about plain ldap://', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    const mode = screen.getByLabelText('Edit Mode');
    expect(
      Array.from((mode as HTMLSelectElement).options).map((o) => o.value),
    ).toEqual(['READ_ONLY', 'WRITABLE']);
    await user.selectOptions(mode, 'WRITABLE');
    expect(
      screen.getByText(/Writing to LDAP needs an encrypted connection/),
    ).toBeInTheDocument();
    await user.click(screen.getByLabelText('Start TLS'));
    expect(
      screen.queryByText(/Writing to LDAP needs an encrypted connection/),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({
      editMode: 'WRITABLE',
      startTls: true,
      syncRegistrations: false,
    });
  });

  it('offers sync registrations only for a writable provider', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    expect(
      screen.queryByLabelText('Sync Registrations'),
    ).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Edit Mode'), 'WRITABLE');
    await user.click(screen.getByLabelText('Start TLS'));
    const sync = screen.getByLabelText('Sync Registrations');
    expect(sync).not.toBeChecked();
    await user.click(sync);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({
      editMode: 'WRITABLE',
      syncRegistrations: true,
    });
  });

  it('shows the sync error the server returns', async () => {
    const user = userEvent.setup();
    server.use(
      http.post(`${BASE}/sync`, () =>
        HttpResponse.json(
          {
            statusCode: 502,
            message:
              'LDAP connection failed: connect ECONNREFUSED 203.0.113.7:389',
          },
          { status: 502 },
        ),
      ),
    );
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    await user.click(screen.getByRole('button', { name: 'Sync All Users' }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await within(screen.getByRole('alertdialog')).findByText(
        'LDAP connection failed: connect ECONNREFUSED 203.0.113.7:389',
      ),
    ).toBeInTheDocument();
  });

  it('runs a changed-users sync and shows its summary', async () => {
    const user = userEvent.setup();
    let mode: string | null = null;
    server.use(
      http.post(`${BASE}/sync`, ({ request }) => {
        mode = new URL(request.url).searchParams.get('mode');
        return HttpResponse.json({
          mode: 'changed',
          message: 'Changed-users sync: 0 added, 2 updated',
        });
      }),
    );
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    await user.click(
      screen.getByRole('button', { name: 'Sync Changed Users' }),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByText('Changed-users sync: 0 added, 2 updated'),
    ).toBeInTheDocument();
    expect(mode).toBe('changed');
  });

  it('shows the connection test error', async () => {
    const user = userEvent.setup();
    server.use(
      http.post(`${BASE}/test-connection`, () =>
        HttpResponse.json({ success: false, error: 'Invalid Credentials' }),
      ),
    );
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    await user.click(screen.getByRole('button', { name: 'Test Connection' }));
    expect(
      await screen.findByText('Connection failed: Invalid Credentials'),
    ).toBeInTheDocument();
  });

  it('lists the mappers and adds a group mapper', async () => {
    const user = userEvent.setup();
    let created: Record<string, unknown> | null = null;
    server.use(
      http.post(`${BASE}/mappers`, async ({ request }) => {
        created = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: 'm-3', ...created }, { status: 201 });
      }),
    );
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    expect(screen.getByText('mail → email')).toBeInTheDocument();
    expect(
      screen.getByText('ou=groups,dc=example,dc=test (member)'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add Mapper' }));
    await user.type(screen.getByLabelText('Mapper Name *'), 'ad groups');
    await user.selectOptions(
      screen.getByLabelText('Type'),
      'group-ldap-mapper',
    );
    await user.type(
      screen.getByLabelText('Groups DN *'),
      'ou=groups,dc=example,dc=test',
    );
    await user.selectOptions(
      screen.getByLabelText('Memberships From'),
      'memberOf',
    );
    await user.type(screen.getByLabelText(/Groups filter/), '(cn=team*)');
    await user.click(screen.getByLabelText(/Nested groups/));
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toEqual({
      name: 'ad groups',
      mapperType: 'group-ldap-mapper',
      ldapAttribute: 'memberOf',
      config: {
        groupsDn: 'ou=groups,dc=example,dc=test',
        groupObjectClass: 'groupOfNames',
        groupsFilter: '(cn=team*)',
        groupNameLdapAttr: 'cn',
        retrieveStrategy: 'memberOf',
        membershipAttrType: 'DN',
        nestedGroups: true,
      },
    });
  });

  it('shows why a mapper was refused', async () => {
    const user = userEvent.setup();
    server.use(
      http.post(`${BASE}/mappers`, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message:
              "userAttribute must be email, firstName, lastName or a custom attribute of the realm; 'title' is neither",
          },
          { status: 400 },
        ),
      ),
    );
    renderDetail();
    await screen.findByRole('heading', { name: 'corp-ldap' });
    await user.click(screen.getByRole('button', { name: 'Add Mapper' }));
    await user.type(screen.getByLabelText('Mapper Name *'), 'title');
    await user.type(screen.getByLabelText('LDAP Attribute *'), 'title');
    await user.type(screen.getByLabelText('User Attribute *'), 'title');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "'title' is neither",
    );
  });

  it('shows readers the LDAP mappings without exposing write or sync actions', async () => {
    mockMe({});
    render(
      <SignedIn>
        <FederationDetailPage />
      </SignedIn>,
      {
        initialUrl: '/console/realms/test-realm/user-federation/fed-1',
        routePattern: '/console/realms/:name/user-federation/:id',
      },
    );
    expect(
      await screen.findByText(/Read-only: your admin role/i),
    ).toBeVisible();
    expect(screen.getByText('mail → email')).toBeVisible();
    expect(screen.getByLabelText(/search filter/i)).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Sync All Users' }),
    ).toBeDisabled();
    expect(
      screen.queryByRole('button', {
        name: /add mapper|edit mapper|delete mapper/i,
      }),
    ).not.toBeInTheDocument();
  });

  it('keeps the filter and identifies a rejected field without issuing a second update', async () => {
    let finish!: () => void;
    const updating = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let updates = 0;
    server.use(
      http.put(`${BASE}/mappers/m-2`, async () => {
        updates++;
        await updating;
        return HttpResponse.json(
          {
            message: 'Check the LDAP filter.',
            errors: { 'config.groupsFilter': ['is invalid'] },
          },
          { status: 422 },
        );
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole('button', { name: 'Edit mapper groups' }),
    );
    const filter = screen.getByLabelText(/Groups filter/);
    expect(filter).toHaveAccessibleDescription(/in parentheses/);
    await user.type(filter, '(cn=team*)');
    const save = screen.getByRole('button', { name: 'Save Mapper' });
    await user.dblClick(save);
    expect(save).toBeDisabled();
    expect(filter).toBeDisabled();
    finish();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Check the LDAP filter.',
    );
    expect(filter).toHaveFocus();
    expect(filter).toHaveAttribute('aria-invalid', 'true');
    expect(filter).toHaveValue('(cn=team*)');
    expect(updates).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('edits an attribute mapper, refreshes its row and keeps unsaved provider fields', async () => {
    let sent: unknown;
    server.use(
      http.put(`${BASE}/mappers/m-1`, async ({ request }) => {
        sent = await request.json();
        Object.assign(federation.mappers![0], sent);
        return HttpResponse.json(federation.mappers![0]);
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    const filter = await screen.findByLabelText(/search filter/i);
    await user.type(filter, '(cn=team)');
    await user.click(screen.getByRole('button', { name: 'Edit mapper email' }));
    expect(screen.getByLabelText('LDAP Attribute *')).toHaveValue('mail');
    await user.type(screen.getByLabelText('LDAP Attribute *'), 'Address');
    await user.click(screen.getByRole('button', { name: 'Save Mapper' }));
    expect(await screen.findByText('Mapper updated.')).toBeVisible();
    expect(sent).toEqual({
      name: 'email',
      mapperType: 'user-attribute-ldap-mapper',
      ldapAttribute: 'mailAddress',
      userAttribute: 'email',
    });
    expect(await screen.findByText('mailAddress → email')).toBeVisible();
    expect(filter).toHaveValue('(cn=team)');
  });

  it('round-trips a group mapper, clears its filter and disallows nested UID groups', async () => {
    federation.mappers![1].config = {
      groupsDn: 'ou=groups,dc=example,dc=test',
      groupsFilter: '(cn=ops*)',
      groupObjectClass: 'group',
      groupNameLdapAttr: 'name',
      nestedGroups: true,
      extra: 'retain',
    };
    let sent: unknown;
    server.use(
      http.put(`${BASE}/mappers/m-2`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json(sent);
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole('button', { name: 'Edit mapper groups' }),
    );
    const filter = screen.getByLabelText(/Groups filter/);
    expect(filter).toHaveValue('(cn=ops*)');
    expect(screen.getByLabelText(/Nested groups/)).toBeChecked();
    await user.clear(filter);
    await user.selectOptions(
      screen.getByLabelText('Membership Values Are'),
      'UID',
    );
    expect(screen.queryByLabelText(/Nested groups/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Membership Attribute'), 'Uid');
    await user.click(screen.getByRole('button', { name: 'Save Mapper' }));
    await waitFor(() =>
      expect(sent).toEqual({
        name: 'groups',
        mapperType: 'group-ldap-mapper',
        ldapAttribute: 'memberUid',
        config: {
          groupsDn: 'ou=groups,dc=example,dc=test',
          groupObjectClass: 'group',
          groupNameLdapAttr: 'name',
          retrieveStrategy: 'member',
          membershipAttrType: 'UID',
          nestedGroups: false,
          extra: 'retain',
        },
      }),
    );
  });

  it('asks before a sync and reports partial results as a warning even on HTTP success', async () => {
    let count = 0;
    server.use(
      http.post(`${BASE}/sync`, () => {
        count++;
        return HttpResponse.json({ failed: 2, message: '3 updated, 2 failed' });
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole('button', { name: 'Sync All Users' }),
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(count).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Sync All Users' }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent(
      'Some LDAP entries could not be synchronized.',
    );
    expect(warning).toHaveTextContent('3 updated, 2 failed');
    expect(count).toBe(1);
  });
});
