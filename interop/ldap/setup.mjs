import assert from 'node:assert/strict';
import { adminRealm, realm } from '../apps.mjs';
import { relyingParty } from '../rp/setup.mjs';

export const rotatedPassword = 'Directory-dummy-97!';

export async function seedFederation(admin, app, connection, group) {
  await admin.admin('POST', '/realms', { name: realm });
  const path = `${adminRealm}/user-federation`;
  const provider = await admin.admin('POST', path, {
    name: app.name,
    providerType: 'ldap',
    editMode: 'READ_ONLY',
    ...connection,
  });
  await admin.admin('POST', `${path}/${provider.id}/mappers`, {
    name: 'directory groups',
    mapperType: 'group-ldap-mapper',
    ldapAttribute: 'member',
    config: group,
  });
  const synced = await admin.admin('POST', `${path}/${provider.id}/sync`, undefined);
  assert.equal(synced.added, 1, 'The administrator sees one user imported from the directory');
  assert.equal(synced.groups.membershipsAdded, 1, 'The administrator sees the directory group membership imported');

  // Every realm has the built-in `groups` scope; it is optional until assigned.
  const scopes = await admin.admin('GET', `${adminRealm}/client-scopes`);
  const scope = scopes.find(({ name }) => name === 'groups');
  const client = await admin.admin('POST', `${adminRealm}/clients`, {
    clientId: app.name,
    clientType: 'CONFIDENTIAL',
    redirectUris: [app.callback],
    grantTypes: ['authorization_code'],
  });
  await admin.admin('POST', `${adminRealm}/clients/${app.name}/default-client-scopes`, { clientScopeId: scope.id });
  return relyingParty(app, client.clientSecret);
}
