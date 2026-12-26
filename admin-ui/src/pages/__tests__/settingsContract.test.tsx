import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/mocks/server';
import { render } from '../../test/utils';
import CustomAttributesPage from '../custom-attributes/CustomAttributesPage';
import GroupCreatePage from '../groups/GroupCreatePage';
import GroupDetailPage from '../groups/GroupDetailPage';
import RoleListPage from '../roles/RoleListPage';
import IdpDetailPage from '../identity-providers/IdpDetailPage';
import RegistrationFieldsPage from '../registration/RegistrationFieldsPage';
import ScimConfigPage from '../scim/ScimConfigPage';
import ServiceAccountDetailPage from '../service-accounts/ServiceAccountDetailPage';
import WebhookDetailPage from '../webhooks/WebhookDetailPage';

const REALM = 'test-realm';
const ADMIN = `/admin/realms/${REALM}`;

function recordPut(path: string, resource: unknown) {
  const sent: { body?: unknown } = {};
  server.use(http.put(path, async ({ request }) => {
    sent.body = await request.json();
    return HttpResponse.json(resource);
  }));
  return sent;
}

describe('Admin settings request bodies', () => {
  it.each(['text', 'number'])('edits a %s attribute with null options and omits unsupported limits', async (type) => {
    const path = `${ADMIN}/custom-attributes`;
    const fields = {
      name: 'department', displayName: 'Department', type,
      required: false, showOnRegistration: false, showOnProfile: true,
    };
    const attribute = { id: 'attr-1', ...fields, options: null };
    server.use(http.get(path, () => HttpResponse.json([attribute])));
    const sent = recordPut(`${path}/${attribute.id}`, attribute);
    const user = userEvent.setup();
    render(<CustomAttributesPage />, {
      initialUrl: `/console/realms/${REALM}/custom-attributes`,
      routePattern: '/console/realms/:name/custom-attributes',
    });

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Display Name')).toHaveValue('Department');
    expect(screen.getAllByRole('spinbutton')).toEqual([screen.getByLabelText('Sort order')]);
    await user.click(screen.getByRole('checkbox', { name: 'Show on Registration' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent.body).toEqual({ ...fields, showOnRegistration: true, mapToOidcClaim: null, sortOrder: 0, options: [] }));
  });

  it('leaves the registration field name out of the update', async () => {
    const path = `/realms/${REALM}/registration/admin/fields`;
    const field = {
      id: 'company-field',
      name: 'company',
      displayName: 'Company',
      type: 'text',
      required: false,
      options: [],
      sortOrder: 0,
      enabled: true,
    };
    server.use(http.get(path, () => HttpResponse.json([field])));
    const sent = recordPut(`${path}/${field.id}`, field);
    const user = userEvent.setup();
    render(<RegistrationFieldsPage />, {
      initialUrl: `/console/realms/${REALM}/registration-fields`,
      routePattern: '/console/realms/:name/registration-fields',
    });

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByPlaceholderText('e.g., company_name')).toHaveAttribute('readonly');
    const label = screen.getByLabelText('Display Name');
    await user.clear(label);
    await user.type(label, 'Company name');
    await user.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(sent.body).toEqual({
      displayName: 'Company name',
      type: 'text',
      required: false,
      placeholder: '',
      helpText: '',
      options: [],
      validationPattern: '',
      defaultValue: '',
      sortOrder: 0,
      enabled: true,
    }));
  });

  it('creates a group with MFA required', async () => {
    let sent: unknown;
    server.use(
      http.get(`${ADMIN}/groups`, () => HttpResponse.json([])),
      http.post(`${ADMIN}/groups`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ id: 'group-1' }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    render(<GroupCreatePage />, {
      initialUrl: `/console/realms/${REALM}/groups/create`,
      routePattern: '/console/realms/:name/groups/create',
    });
    await user.type(await screen.findByLabelText(/Group Name/), 'managers');
    const checkbox = screen.getByRole('checkbox', { name: /Require MFA/ });
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(sent).toEqual({ name: 'managers', requireMfa: true }));
  });

  it('sends null for a cleared group parent and description and false for cleared MFA', async () => {
    const group = { id: 'child', name: 'Child', parentId: 'parent', description: 'Description', requireMfa: true, subGroups: [] };
    const path = `${ADMIN}/groups/${group.id}`;
    server.use(
      http.get(path, () => HttpResponse.json(group)),
      http.get(`${ADMIN}/groups`, () => HttpResponse.json([{ id: 'parent', name: 'Parent' }])),
    );
    const sent = recordPut(path, group);
    const user = userEvent.setup();
    render(<GroupDetailPage />, {
      initialUrl: `/console/realms/${REALM}/groups/${group.id}`,
      routePattern: '/console/realms/:name/groups/:groupId',
    });

    await user.clear(await screen.findByLabelText('Description'));
    await user.selectOptions(screen.getByLabelText('Parent Group'), '');
    const checkbox = screen.getByRole('checkbox', { name: /Require MFA/ });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(sent.body).toEqual({ name: 'Child', description: null, parentId: null, requireMfa: false }));
  });

  it('sets MFA at realm-role creation and updates only that flag on an existing role', async () => {
    const path = `${ADMIN}/roles`;
    const role = { id: 'role-1', name: 'reviewer', requireMfa: true, createdAt: '2026-01-01T00:00:00Z' };
    let created: unknown;
    let updated: unknown;
    server.use(
      http.get(path, () => HttpResponse.json([role])),
      http.post(path, async ({ request }) => {
        created = await request.json();
        return HttpResponse.json({ id: 'role-2' }, { status: 201 });
      }),
      http.patch(`${path}/reviewer`, async ({ request }) => {
        updated = await request.json();
        return HttpResponse.json({ ...role, requireMfa: false });
      }),
    );
    const user = userEvent.setup();
    render(<RoleListPage />, {
      initialUrl: `/console/realms/${REALM}/roles`,
      routePattern: '/console/realms/:name/roles',
    });
    const existing = await screen.findByRole('checkbox', { name: 'Require MFA for reviewer' });
    expect(existing).toBeChecked();
    await user.click(existing);
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(updated).toEqual({ requireMfa: false }));
    await user.click(screen.getByRole('button', { name: 'Create Role' }));
    await user.type(screen.getByLabelText('Role Name'), 'manager');
    await user.click(screen.getByRole('checkbox', { name: 'Require MFA' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(created).toMatchObject({ name: 'manager', requireMfa: true }));
  });

  it('explicitly clears optional identity provider fields', async () => {
    const idp = {
      alias: 'partner',
      providerType: 'oidc',
      clientId: 'idp-client',
      clientSecret: '••••••',
      authorizationUrl: 'https://example.com/authorize',
      tokenUrl: 'https://example.com/token',
      userinfoUrl: 'https://example.com/userinfo',
      jwksUrl: 'https://example.com/jwks',
      issuer: 'https://example.com/issuer',
      defaultScopes: 'openid profile',
      displayName: 'Partner display',
      enabled: true,
      trustEmail: false,
      linkOnly: false,
      syncUserProfile: true,
    };
    const path = `${ADMIN}/identity-providers/partner`;
    server.use(
      http.get(path, () => HttpResponse.json(idp)),
      http.get(`${path}/mappers`, () => HttpResponse.json([])),
    );
    const sent = recordPut(path, idp);
    const user = userEvent.setup();
    render(<IdpDetailPage />, {
      initialUrl: `/console/realms/${REALM}/identity-providers/partner`,
      routePattern: '/console/realms/:name/identity-providers/:alias',
    });
    for (const value of [idp.displayName, idp.userinfoUrl, idp.jwksUrl, idp.issuer, idp.defaultScopes]) {
      await user.clear(await screen.findByDisplayValue(value));
    }
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(sent.body).toMatchObject({
      displayName: null,
      userinfoUrl: null,
      jwksUrl: null,
      issuer: null,
      defaultScopes: '',
    }));
  });

  it.each([
    {
      collection: 'webhooks',
      param: 'webhookId',
      extraPath: 'deliveries',
      component: <WebhookDetailPage />,
      fields: { url: 'https://example.com/webhook', eventTypes: ['user.login'] },
    },
    {
      collection: 'service-accounts',
      param: 'accountId',
      extraPath: 'api-keys',
      component: <ServiceAccountDetailPage />,
      fields: { name: 'Console identity' },
    },
  ])('clears descriptions on $collection', async ({ collection, param, extraPath, component, fields }) => {
    const resource = { id: 'record', enabled: true, description: 'Old description', ...fields };
    const path = `${ADMIN}/${collection}/record`;
    server.use(
      http.get(path, () => HttpResponse.json(resource)),
      http.get(`${path}/${extraPath}`, () => HttpResponse.json([])),
    );
    server.use(http.get(`${ADMIN}/webhooks/event-types`, () => HttpResponse.json([])));
    const sent = recordPut(path, resource);
    const user = userEvent.setup();
    render(component, {
      initialUrl: `/console/realms/${REALM}/${collection}/record`,
      routePattern: `/console/realms/:name/${collection}/:${param}`,
    });
    await user.clear(await screen.findByDisplayValue('Old description'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(sent.body).toMatchObject({ description: null }));
  });
});

describe('SCIM token responses', () => {
  it('shows the one-time token from creation and lists only the saved metadata', async () => {
    const path = `${ADMIN}/scim`;
    const saved = { id: 'token-1', name: 'Directory import', enabled: true, revoked: false };
    let created = false;
    server.use(
      http.get(`${path}/status`, () => HttpResponse.json({ activeTokens: created ? 1 : 0 })),
      http.get(`${path}/attribute-mappings`, () => HttpResponse.json([])),
      http.get(`${path}/tokens`, () => HttpResponse.json(created ? [saved] : [])),
      http.post(`${path}/tokens`, () => {
        created = true;
        return HttpResponse.json({ ...saved, token: 'one-time-value' }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    render(<ScimConfigPage />, {
      initialUrl: `/console/realms/${REALM}/scim`,
      routePattern: '/console/realms/:name/scim',
    });

    await user.click(await screen.findByRole('button', { name: 'Create Token' }));
    await user.type(screen.getByLabelText('Name'), saved.name);
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('one-time-value')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('one-time-value')).not.toBeInTheDocument();
    expect(await screen.findByText(saved.name)).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: 'Prefix' })).not.toBeInTheDocument();
  });
});
