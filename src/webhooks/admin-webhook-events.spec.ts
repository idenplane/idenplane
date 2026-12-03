import {
  OperationType,
  type OperationTypeValue,
} from '../events/event-types.js';
import { adminWebhookEvent } from './admin-webhook-events.js';

const { CREATE, UPDATE, PATCH, DELETE } = OperationType;
const R = '/admin/realms/acme';

describe('adminWebhookEvent', () => {
  it.each<[OperationTypeValue, string, string, Record<string, string>]>([
    [UPDATE, R, 'realm.updated', {}],
    [UPDATE, `${R}/users/u1`, 'user.updated', { userId: 'u1' }],
    [DELETE, `${R}/users/u1`, 'user.deleted', { userId: 'u1' }],
    [
      CREATE,
      `${R}/users/u1/role-mappings/realm`,
      'role.assigned',
      { userId: 'u1' },
    ],
    [
      DELETE,
      `${R}/users/u1/role-mappings/realm`,
      'role.removed',
      { userId: 'u1' },
    ],
    [
      CREATE,
      `${R}/users/u1/role-mappings/clients/c1`,
      'role.assigned',
      { userId: 'u1', clientId: 'c1' },
    ],
    [
      CREATE,
      `${R}/groups/g1/role-mappings`,
      'role.assigned',
      { groupId: 'g1' },
    ],
    [DELETE, `${R}/groups/g1/role-mappings`, 'role.removed', { groupId: 'g1' }],
    [
      CREATE,
      `${R}/groups/g1/role-mappings/clients/c1`,
      'role.assigned',
      { groupId: 'g1', clientId: 'c1' },
    ],
    [
      DELETE,
      `${R}/groups/g1/role-mappings/clients/c1`,
      'role.removed',
      { groupId: 'g1', clientId: 'c1' },
    ],
    [
      CREATE,
      `${R}/users/u1/groups/g1`,
      'group.member_added',
      { userId: 'u1', groupId: 'g1' },
    ],
    [
      UPDATE,
      `${R}/users/u1/groups/g1`,
      'group.member_added',
      { userId: 'u1', groupId: 'g1' },
    ],
    [
      DELETE,
      `${R}/users/u1/groups/g1`,
      'group.member_removed',
      { userId: 'u1', groupId: 'g1' },
    ],
    [UPDATE, `${R}/clients/my-app`, 'client.updated', { clientId: 'my-app' }],
    [DELETE, `${R}/clients/my-app`, 'client.deleted', { clientId: 'my-app' }],
    [CREATE, '/scim/v2/Users/u1', 'user.created', { userId: 'u1' }],
    [PATCH, '/scim/v2/Users/u1', 'user.updated', { userId: 'u1' }],
    [UPDATE, '/scim/v2/Users/u1', 'user.updated', { userId: 'u1' }],
    [DELETE, '/scim/v2/Users/u1', 'user.deleted', { userId: 'u1' }],
    [UPDATE, `${R}/groups/g1`, 'group.updated', { groupId: 'g1' }],
    [DELETE, `${R}/groups/g1`, 'group.deleted', { groupId: 'g1' }],
    [CREATE, '/scim/v2/Groups/g1', 'group.created', { groupId: 'g1' }],
    [UPDATE, '/scim/v2/Groups/g1', 'group.updated', { groupId: 'g1' }],
    [PATCH, '/scim/v2/Groups/g1', 'group.updated', { groupId: 'g1' }],
    [DELETE, '/scim/v2/Groups/g1', 'group.deleted', { groupId: 'g1' }],
  ])('%s %s is %s', (operationType, resourcePath, eventType, ids) => {
    expect(adminWebhookEvent({ operationType, resourcePath })).toEqual({
      eventType,
      ids,
    });
  });

  it('names a created user or client by the id the creation returned', () => {
    expect(
      adminWebhookEvent({
        operationType: CREATE,
        resourcePath: `${R}/users`,
        createdId: 'u9',
      }),
    ).toEqual({ eventType: 'user.created', ids: { userId: 'u9' } });
    expect(
      adminWebhookEvent({
        operationType: CREATE,
        resourcePath: `${R}/clients`,
        createdId: 'id9',
      }),
    ).toEqual({ eventType: 'client.created', ids: { id: 'id9' } });
    expect(
      adminWebhookEvent({ operationType: CREATE, resourcePath: `${R}/users` }),
    ).toEqual({ eventType: 'user.created', ids: {} });
    expect(
      adminWebhookEvent({
        operationType: CREATE,
        resourcePath: `${R}/groups`,
        createdId: 'g9',
      }),
    ).toEqual({ eventType: 'group.created', ids: { groupId: 'g9' } });
  });

  it('matches the fixed words of a path in any case', () => {
    expect(
      adminWebhookEvent({
        operationType: DELETE,
        resourcePath: '/ADMIN/realms/acme/Users/U1',
      }),
    ).toEqual({ eventType: 'user.deleted', ids: { userId: 'U1' } });
  });

  it.each<[OperationTypeValue, string]>([
    [CREATE, '/admin/realms'],
    [CREATE, '/admin/realms/import'],
    [DELETE, R],
    [CREATE, `${R}/smtp/test`],
    [UPDATE, `${R}/users/u1/reset-password`],
    [DELETE, `${R}/users/u1/consents`],
    [CREATE, `${R}/roles`],
    [CREATE, `${R}/groups/g1`],
    [CREATE, `${R}/clients/c1/roles`],
    [CREATE, `${R}/clients/c1/regenerate-secret`],
    [UPDATE, `${R}/user-federation/f1/sync`],
    [UPDATE, `${R}/webhooks/w1`],
    [CREATE, '/scim/v2/Bulk'],
  ])('%s %s has no webhook event', (operationType, resourcePath) => {
    expect(adminWebhookEvent({ operationType, resourcePath })).toBeNull();
  });
});
