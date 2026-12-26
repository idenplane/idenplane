// Realm settings and user data that an upgrade must carry across, beyond the
// sign-in basics of seed.mjs. MODE=seed runs on the previous release, so it
// uses only API calls that release has. MODE=verify runs after the upgrade.
//
//   IDENPLANE_URL, ADMIN_API_KEY
//   MODE            seed | verify
//   STATE_FILE      throwaway secrets; never upload
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Idenplane, env, log, assert, decodeJwt } from '../lib/idenplane.mjs';

const idp = new Idenplane(env('IDENPLANE_URL'), env('ADMIN_API_KEY'));
const stateFile = env('STATE_FILE');
const realm = 'upgrade';
const redirectUri = 'http://localhost/upgrade/callback';
const api = 'https://orders.example.com';
const password = () => `Upg-${randomBytes(9).toString('base64url')}-sample`;
const admin = (method, path, body) => idp.admin(method, `/realms/${realm}${path}`, body);

/** The registration endpoints are under /realms, not /admin. */
async function registration(method, path, body, adminKey = false) {
  const res = await fetch(idp.url(`/realms/${realm}/registration${path}`), {
    method,
    headers: {
      'content-type': 'application/json',
      ...(adminKey ? { 'x-admin-api-key': idp.adminApiKey } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}

async function scim(token, method, path, body) {
  const res = await fetch(idp.url(`/scim/v2/${realm}${path}`), {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

const signIn = (state, client, user, extra = {}) =>
  idp.browserSignIn({
    realm,
    redirectUri,
    clientId: client,
    clientSecret: state.secrets[client],
    username: user,
    password: state.passwords[user],
    ...extra,
  });
const scopesOf = (tokens) => (decodeJwt(tokens.access_token).payload.scope ?? '').split(' ');
const claims = (tokens) => decodeJwt(tokens.id_token).payload;
const list = (r) => (Array.isArray(r) ? r : (r.data ?? r.items ?? r.fields ?? []));

async function seed() {
  const state = { secrets: {}, passwords: {}, ids: {} };
  await idp.admin('POST', '/realms', {
    name: realm,
    enabled: true,
    rateLimitEnabled: false,
    bruteForceEnabled: false,
    registrationAllowed: true,
    requireEmailVerification: false,
    scimEnabled: true,
  });

  for (const username of ['carol', 'dave']) {
    state.passwords[username] = password();
    const user = await admin('POST', '/users', {
      username,
      email: `${username}@example.com`,
      firstName: username,
      lastName: 'Upgrade',
      enabled: true,
      emailVerified: true,
      password: state.passwords[username],
    });
    state.ids[username] = user.id;
  }

  const confidential = async (clientId, extra = {}) => {
    const client = await admin('POST', '/clients', {
      clientId,
      clientType: 'CONFIDENTIAL',
      enabled: true,
      requireConsent: false,
      redirectUris: [redirectUri],
      grantTypes: ['authorization_code', 'refresh_token', 'client_credentials'],
      ...extra,
    });
    state.secrets[clientId] = client.clientSecret;
  };
  await confidential('web');
  await confidential('consent-app', { requireConsent: true });
  await confidential('orders-api', { resourceIdentifier: api, grantTypes: ['client_credentials'] });

  // A resource server and a caller with one of its scopes.
  const ordersRead = await admin('POST', '/client-scopes', { name: 'orders:read' });
  await admin('POST', '/clients/web/optional-client-scopes', { clientScopeId: ordersRead.id });

  // Two organizations; carol is in both, and asks for one.
  const organization = list(await admin('GET', '/client-scopes')).find((s) => s.name === 'organization');
  await admin('POST', '/clients/web/optional-client-scopes', { clientScopeId: organization.id });
  for (const slug of ['acme', 'beta']) {
    await admin('POST', '/organizations', { slug, name: slug });
    await admin('POST', `/organizations/${slug}/members`, { userId: state.ids.carol });
  }

  // Consent categories: stored by 1.6.1, but shown on the form only since 1.7.
  const category = (body) => admin('POST', '/consent-categories', body);
  await category({ key: 'basic', displayName: 'Basic profile', required: true, scopes: ['profile'] });
  state.ids.contact = (await category({ key: 'contact', displayName: 'Contact', scopes: ['email'] })).id;
  const consented = await signIn(state, 'consent-app', 'carol', { allowCategories: [] });
  assert(scopesOf(consented.tokens).includes('email'), 'carol did not grant email on the previous release');
  state.refreshToken = consented.tokens.refresh_token;

  // Registration fields, one with a pattern that no engine should run: the
  // previous releases stored it unchecked.
  for (const field of [
    { name: 'company', displayName: 'Company', required: true, validationPattern: '[A-Z][a-z]+' },
    { name: 'legacy_code', displayName: 'Legacy code', validationPattern: '(a+)+$' },
  ]) {
    const r = await registration('POST', '/admin/fields', field, true);
    assert(r.status === 201, `registration field ${field.name}: ${r.status} ${r.text.slice(0, 200)}`);
  }

  await admin('POST', '/custom-attributes', { name: 'department', displayName: 'Department', mapToOidcClaim: 'department' });
  await admin('PUT', `/users/${state.ids.carol}/attributes`, { attributes: { department: 'Finance' } });

  // A SCIM token without a scope choice: stored with the old schema names.
  state.secrets.scim = (await admin('POST', '/scim/tokens', { name: 'legacy' })).token;
  const users = await scim(state.secrets.scim, 'GET', '/Users');
  assert(users.status === 200, `SCIM list on the previous release: ${users.status} ${users.text.slice(0, 200)}`);

  state.ids.policy = (await admin('POST', '/risk-policies', { name: 'empty', conditions: {}, action: 'NO_ACTION' })).id;
  state.ids.nhi = (await admin('POST', '/nhi', { name: 'sensor-1', identityType: 'IOT_DEVICE' })).id;

  const before = await signIn(state, 'web', 'carol', { scope: 'openid profile email organization:acme' });
  state.claims = pick(claims(before.tokens));
  assert(JSON.stringify(state.claims.organization ?? '').includes('acme'), `no organization claim before the upgrade: ${JSON.stringify(state.claims)}`);
  writeFileSync(stateFile, JSON.stringify(state));
  log('upgrade features seeded');
}

const pick = ({ sub, email, organization, department }) => ({ sub, email, organization, department });

async function verify() {
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const checks = [];
  const check = async (name, fn) => {
    let error = '';
    try {
      await fn();
    } catch (e) {
      error = e.message;
    }
    checks.push({ name, error });
    log(`${error ? 'FAIL' : 'PASS'} ${name}${error && `: ${error}`}`);
  };

  await check('a consent given before keeps its refresh token and scopes', async () => {
    const r = await idp.refresh(realm, 'consent-app', state.secrets['consent-app'], state.refreshToken);
    assert(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
    assert(scopesOf(r.json).includes('email'), `scopes now ${scopesOf(r.json)}`);
  });
  await check('that user is asked again at most once', async () => {
    const allow = { allowCategories: [state.ids.contact] };
    const first = await signIn(state, 'consent-app', 'carol', allow);
    assert(first.consentPages <= 1, `consent page shown ${first.consentPages} times in one sign-in`);
    assert(scopesOf(first.tokens).includes('email'), `scopes now ${scopesOf(first.tokens)}`);
    log(`consent page shown to carol: ${first.consentPages}`);
    const second = await signIn(state, 'consent-app', 'carol', allow);
    assert(second.consentPages === 0, 'asked again after answering');
  });
  await check('an optional consent category left unticked is respected', async () => {
    const first = await signIn(state, 'consent-app', 'dave');
    assert(first.consentPages === 1, `consent page shown ${first.consentPages} times`);
    const scopes = scopesOf(first.tokens);
    assert(scopes.includes('profile') && !scopes.includes('email'), `scopes: ${scopes}`);
    const second = await signIn(state, 'consent-app', 'dave');
    assert(second.consentPages === 0 && !scopesOf(second.tokens).includes('email'), 'the refusal was not remembered');
  });

  await check('claims are the same (organization, custom attribute)', async () => {
    const { tokens } = await signIn(state, 'web', 'carol', { scope: 'openid profile email organization:acme' });
    const now = pick(claims(tokens));
    assert(JSON.stringify(now) === JSON.stringify(state.claims), `${JSON.stringify(state.claims)} became ${JSON.stringify(now)}`);
  });

  await check('a resource server still accepts its callers', async () => {
    const r = await idp.clientCredentials(realm, 'web', state.secrets.web, { scope: 'orders:read', resource: api });
    assert(r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
    const { aud, scope } = decodeJwt(r.json.access_token).payload;
    assert([aud].flat().includes(api) && scope.includes('orders:read'), `aud ${aud}, scope ${scope}`);
  });

  await check('registration fields apply, and an unsafe stored pattern does not break sign-up', async () => {
    const register = (username, attributes) =>
      registration('POST', '/register', { username, email: `${username}@example.com`, password: password(), attributes });
    const fields = await registration('GET', '/fields');
    assert(fields.status === 200, `fields: ${fields.status} ${fields.text.slice(0, 200)}`);
    const missing = await register('erin', {});
    assert(missing.status === 400, `without the required field: ${missing.status}`);
    const invalid = await register('erin', { company: '123' });
    assert(invalid.status === 400, `with an invalid value: ${invalid.status}`);
    const ok = await register('erin', { company: 'Acme', legacy_code: `${'a'.repeat(40)}!` });
    assert(ok.status === 201, `valid registration: ${ok.status} ${ok.text.slice(0, 200)}`);
  });

  await check('a SCIM token without explicit scopes keeps full access', async () => {
    const users = await scim(state.secrets.scim, 'GET', '/Users');
    assert(users.status === 200, `list users: ${users.status} ${users.text.slice(0, 200)}`);
    const created = await scim(state.secrets.scim, 'POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'frank',
      emails: [{ value: 'frank@example.com', primary: true }],
    });
    assert(created.status === 201, `create user: ${created.status} ${created.text.slice(0, 200)}`);
    const groups = await scim(state.secrets.scim, 'GET', '/Groups');
    assert(groups.status === 200, `list groups: ${groups.status} ${groups.text.slice(0, 200)}`);
  });

  await check('risk policies and non-human identities can be read', async () => {
    assert((await admin('GET', `/risk-policies/${state.ids.policy}`)).name === 'empty', 'risk policy');
    assert((await admin('GET', `/nhi/${state.ids.nhi}`)).name === 'sensor-1', 'non-human identity');
  });

  const failed = checks.filter((c) => c.error);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const cell = (t) => t.replace(/[\\|]/g, '\\$&').replace(/\r?\n/g, ' ').slice(0, 200);
    const rows = checks.map((c) => `| ${c.error ? '**FAIL**' : 'PASS'} | ${c.name} | ${cell(c.error)} |`);
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, `### Upgrade test: features\n\n| Result | Check | Detail |\n|---|---|---|\n${rows.join('\n')}\n\n`, { flag: 'a' });
  }
  log(`${checks.length - failed.length} of ${checks.length} feature checks passed`);
  if (failed.length) process.exit(1);
}

await idp.waitReady();
await (env('MODE') === 'seed' ? seed() : verify());
