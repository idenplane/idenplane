import assert from 'node:assert/strict';
import { adminRealm, groupMapper, groupName, realm, user } from '../apps.mjs';
import { waitForCommand } from '../compose.cjs';
import { relyingParty } from '../rp/setup.mjs';

const cli = '/opt/keycloak/bin/kcadm.sh';
const scopeName = 'interop-groups';
export const roleName = 'interop-reviewer';

function checkReport(report, dryRun, scopes) {
  const action = dryRun ? 'dry run' : 'import';
  console.log(`Keycloak ${action} report: ${JSON.stringify(report)}`);
  assert.equal(report.source, 'keycloak', 'The administrator receives a Keycloak migration report');
  assert.equal(report.dryRun, dryRun, `The report identifies the requested ${action}`);
  assert.deepEqual(report.errors, [], `The administrator sees no errors in the ${action} report`);
  // A stock Keycloak realm gives two warnings: its client registration
  // policies come over with registration left off, and its conditional
  // second-factor flow leaves realm-wide MFA off.
  assert.equal(report.warnings.length, 2,
    `The ${action} reports only Keycloak’s client registration policies and conditional second-factor flow`);
  assert.ok(report.warnings.every((warning) => warning.entity === 'realm'));
  assert.ok(report.warnings.some((warning) =>
    /^The realm’s client registration policies were imported .+ stays off until you turn it on/.test(warning.message)),
  `The ${action} explains that dynamic client registration stays off`);
  assert.ok(report.warnings.some((warning) =>
    /^The browser flow asks for a second factor only .+\(a CONDITIONAL sub-flow.+mfaRequired off\)/.test(warning.message)),
  `The ${action} explains that the migrated realm does not require MFA`);
  const expected = { realms: 1, users: 1, clients: 1, roles: 1, groups: 1, scopes };
  for (const [entity, count] of Object.entries(expected)) {
    assert.deepEqual(report.summary[entity], { created: count, skipped: 0, failed: 0 },
      `The administrator sees the expected ${entity} counts in the ${action} report`);
  }
  for (const [entity, counts] of Object.entries(report.summary).filter(([entity]) => !Object.hasOwn(expected, entity))) {
    assert.deepEqual(counts, { created: 0, skipped: 0, failed: 0 },
      `The administrator sees no ${entity} in this fixture’s ${action} report`);
  }
}

export async function prepare({ app, admin, compose }) {
  compose.up();
  await waitForCommand('the Keycloak bootstrap admin', () =>
    compose.exec(['sh', '-ec', `exec ${cli} config credentials --server http://localhost:8080 --realm master \
      --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"`], { capture: true, quiet: true }));
  compose.exec([cli, 'create', 'realms', '-s', `realm=${realm}`, '-s', 'enabled=true']);
  const inRealm = (verb, resource, ...args) =>
    compose.exec([cli, verb, resource, '-r', realm, ...args], { capture: true })?.trim();
  const create = (resource, ...settings) =>
    inRealm('create', resource, '-i', ...settings.flatMap((setting) => ['-s', setting]));

  const userId = create('users', `username=${user.username}`, 'enabled=true', 'emailVerified=true',
    `email=${user.email}`, `firstName=${user.firstName}`, `lastName=${user.lastName}`);
  compose.exec([cli, 'set-password', '-r', realm, '--username', user.username, '--new-password', user.password]);
  create('roles', `name=${roleName}`);
  const groupId = create('groups', `name=${groupName}`);
  inRealm('update', `users/${userId}/groups/${groupId}`, '-n', '-s', `id=${groupId}`);
  compose.exec([cli, 'add-roles', '-r', realm, '--gname', groupName, '--rolename', roleName]);

  const clientId = create('clients', `clientId=${app.name}`, 'enabled=true', 'protocol=openid-connect',
    'publicClient=false', 'clientAuthenticatorType=client-secret', 'standardFlowEnabled=true',
    'directAccessGrantsEnabled=false', `redirectUris=["${app.callback}"]`);
  const scopeId = create('client-scopes', `name=${scopeName}`, 'protocol=openid-connect');
  create(`client-scopes/${scopeId}/protocol-mappers/models`, `name=${groupMapper.name}`, 'protocol=openid-connect',
    `protocolMapper=${groupMapper.mapperType}`, `config=${JSON.stringify(groupMapper.config)}`);
  inRealm('update', `clients/${clientId}/default-client-scopes/${scopeId}`, '-n', '-s', `id=${scopeId}`);

  // H2's file database has one owner at a time. Run the CLI export with
  // the same data volume after stopping the server, and keep it stopped.
  compose.run(['stop', app.name]);
  const exported = compose.run(['run', '--rm', '--no-deps', '-T', '--entrypoint', '/bin/bash', app.name, '-ec',
    `/opt/keycloak/bin/kc.sh export --realm=${realm} --users=same_file --file=/tmp/interop-realm.json >&2
     cat /tmp/interop-realm.json`], { capture: true });
  const data = JSON.parse(exported);
  const client = data.clients.find(({ clientId }) => clientId === app.name);
  assert.ok(client?.secret && !/^\*+$/.test(client.secret), 'The CLI export preserves the confidential client’s secret');
  const credential = data.users.find(({ username }) => username === user.username)?.credentials?.find(({ type }) => type === 'password');
  assert.ok(credential?.credentialData && credential?.secretData && !credential.value,
    'The CLI export carries the visitor’s password hash');
  assert.ok(client.defaultClientScopes.includes(scopeName), 'The exported client is assigned its group scope');
  assert.ok(data.clientScopes.find(({ name }) => name === scopeName)?.protocolMappers
    .some(({ protocolMapper }) => protocolMapper === groupMapper.mapperType), 'The CLI export carries the group membership mapper');

  const path = '/migration/keycloak';
  checkReport(await admin.admin('POST', path, { data, dryRun: true }), true, data.clientScopes.length);
  await admin.admin('GET', adminRealm, undefined, { expect: [404] });
  checkReport(await admin.admin('POST', path, { data }), false, data.clientScopes.length);
  assert.equal(compose.run(['ps', '--status', 'running', '-q', app.name], { capture: true }).trim(), '',
    'The visitor can sign in through Idenplane with the source Keycloak container stopped');
  return relyingParty(app, client.secret);
}
