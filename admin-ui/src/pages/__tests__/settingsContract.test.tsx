import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/mocks/server';
import { render } from '../../test/utils';
import GroupDetailPage from '../groups/GroupDetailPage';
import IdpDetailPage from '../identity-providers/IdpDetailPage';
import RegistrationFieldsPage from '../registration/RegistrationFieldsPage';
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

  it('sends null for a group with no parent and no description', async () => {
    const group = { id: 'child', name: 'Child', parentId: 'parent', description: 'Description', subGroups: [] };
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
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(sent.body).toEqual({ name: 'Child', description: null, parentId: null }));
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
