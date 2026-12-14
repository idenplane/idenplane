import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { adminApi, adminRealm, apps, discover, discoveryUrl, groupName, issuer, realm, tokenLifetime, user } from './apps.mjs';

const root = new URL('../', import.meta.url);
const logs = new URL('./.logs/', import.meta.url);

async function seed(admin) {
  await admin.admin('POST', '/realms', { name: realm, accessTokenLifespan: tokenLifetime });
  const visitor = await admin.admin('POST', `${adminRealm}/users`, user);
  const group = await admin.admin('POST', `${adminRealm}/groups`, { name: groupName });
  await admin.admin('PUT', `${adminRealm}/users/${visitor.id}/groups/${group.id}`);
  const scope = await admin.admin('POST', `${adminRealm}/client-scopes`, { name: 'groups' });
  await admin.admin('POST', `${adminRealm}/client-scopes/${scope.id}/protocol-mappers`, {
    name: 'groups',
    mapperType: 'oidc-group-membership-mapper',
    config: {
      'claim.name': 'groups',
      'full.path': 'false',
      'id.token.claim': 'true',
      'userinfo.token.claim': 'true',
      'access.token.claim': 'false',
    },
  });

  const secrets = new Map();
  for (const app of Object.values(apps)) {
    const client = await admin.admin('POST', `${adminRealm}/clients`, {
      clientId: app.name,
      clientType: 'CONFIDENTIAL',
      redirectUris: [app.callback],
      postLogoutRedirectUris: [app.signedOut],
      grantTypes: ['authorization_code', 'refresh_token'],
    });
    await admin.admin('POST', `${adminRealm}/clients/${app.name}/default-client-scopes`, { clientScopeId: scope.id });
    if (!client.clientSecret) throw new Error(`No secret issued for ${app.name}`);
    secrets.set(app.name, client.clientSecret);
  }
  return secrets;
}

// Nextcloud passes the login page's extra sign-in buttons as base64 JSON initial state.
function alternativeLogins(html) {
  const value = /id="initial-state-core-alternativeLogins" value="([^"]*)"/.exec(html)?.[1];
  return value ? JSON.parse(Buffer.from(value, 'base64').toString('utf8')) : [];
}

async function waitForHttp(url, ready = (response) => response.ok, processExited) {
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    if (processExited?.()) throw new Error(`The app exited before ${url} became ready`);
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3_000) });
      if (await ready(response)) return;
    } catch {
      // The port may still be closed while the app starts.
    }
    await setTimeout(1_000);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function startHostApp(app, command, args, env) {
  mkdirSync(logs, { recursive: true });
  const log = openSync(new URL(`${app}.log`, logs), 'w');
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', log, log] });
  closeSync(log);
  // Attach the error handler immediately, while the readiness probe is running.
  const exited = once(child, 'exit');
  exited.catch(() => {});
  return { child, exited };
}

async function main(name, runTests) {
  if (!Object.hasOwn(apps, name)) throw new Error(`Choose one app: ${Object.keys(apps).join(', ')}`);
  const app = apps[name];
  const admin = adminApi(new URL('.env', root));
  await admin.waitReady();
  const secrets = await seed(admin);
  const metadata = await discover();
  const logout = new URL(metadata.end_session_endpoint);
  logout.searchParams.set('client_id', name);
  logout.searchParams.set('post_logout_redirect_uri', app.signedOut);
  const env = {
    ...process.env,
    COMPOSE_PROJECT_NAME: process.env.COMPOSE_PROJECT_NAME ?? 'idenplane-interop',
    INTEROP_ISSUER: issuer,
    INTEROP_CLIENT_SECRET: secrets.get(name),
    INTEROP_LOGOUT_URL: logout.href,
    INTEROP_AUTH_URL: metadata.authorization_endpoint,
    INTEROP_TOKEN_URL: metadata.token_endpoint,
    INTEROP_USERINFO_URL: metadata.userinfo_endpoint,
    INTEROP_JWKS_URL: metadata.jwks_uri,
    INTEROP_COOKIE_SECRET: randomBytes(32).toString('base64url'),
  };
  function compose(...args) {
    const result = spawnSync('docker', [
      'compose', '--env-file', '.env.example', '--env-file', '.env',
      '-f', 'docker-compose.yml', '-f', 'walkthrough/compose.mail.yml',
      '-f', 'interop/compose.yml', '-f', `interop/${name}/compose.yml`,
      ...args,
    ], { cwd: root, env, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Compose ${args[0]} failed for ${name} (${result.signal ?? result.status})`);
  }
  let host;
  const stopHost = () => host?.child.kill();

  process.on('SIGTERM', stopHost);
  process.on('SIGINT', stopHost);
  try {
    if (name === 'spring') {
      host = startHostApp(name, 'java', ['-jar', 'interop/spring/target/interop-spring.jar'], env);
      await waitForHttp(`${app.origin}/login`, undefined, () => host.child.exitCode !== null || host.child.pid === undefined);
    } else {
      if (name === 'oauth2-proxy') {
        host = startHostApp(name, process.execPath, ['interop/oauth2-proxy/upstream.mjs'], env);
        await waitForHttp('http://127.0.0.1:4280/signed-out', undefined, () => host.child.exitCode !== null || host.child.pid === undefined);
      }
      compose('up', '-d', '--no-deps', name);
      if (name === 'gitea') {
        await waitForHttp(`${app.origin}/api/healthz`);
        compose('exec', '-T', '--user', 'git', name, 'gitea', '--config', '/data/gitea/conf/app.ini',
          'admin', 'auth', 'add-oauth', '--name', 'Idenplane', '--provider', 'openidConnect',
          '--key', name, '--secret', secrets.get(name), '--auto-discover-url', discoveryUrl, '--scopes', 'profile,email');
        compose('restart', name);
        await waitForHttp(`${app.origin}/user/login`, async (response) =>
          response.ok && (await response.text()).includes('/user/oauth2/Idenplane'));
      } else if (name === 'nextcloud') {
        await waitForHttp(`${app.origin}/status.php`, async (response) =>
          response.ok && (await response.json()).installed === true);
        compose('exec', '-T', '--user', 'www-data', '--env', 'INTEROP_CLIENT_SECRET', name,
          'sh', '/interop-configure.sh', discoveryUrl, app.signedOut);
        // occ runs in its own PHP process: Apache's APCu cache still has the app list
        // from before user_oidc was enabled, so the login page shows no Idenplane button.
        compose('restart', name);
        await waitForHttp(`${app.origin}/index.php/login`, async (response) =>
          response.ok && alternativeLogins(await response.text()).length > 0);
      } else {
        const path = name === 'grafana' ? '/api/health' : '/ready';
        await waitForHttp(app.origin + path);
      }
    }

    console.log(`${name} is ready at ${app.origin}`);
    if (runTests) {
      const playwright = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', `${name}\\.spec\\.ts$`], {
        cwd: new URL('./', import.meta.url),
        stdio: 'inherit',
      });
      const [status] = await once(playwright, 'exit');
      process.exitCode = status ?? 1;
    } else if (host) {
      const [status, signal] = await host.exited;
      if (!signal && status !== 0) process.exitCode = status ?? 1;
    }
  } finally {
    process.off('SIGTERM', stopHost);
    process.off('SIGINT', stopHost);
    stopHost();
    await host?.exited.catch(() => {});
  }
}

if (process.argv[2] === 'events') {
  const admin = adminApi(new URL('.env', root));
  const login = await admin.admin('GET', `${adminRealm}/events?max=100`);
  const adminEvents = await admin.admin('GET', `${adminRealm}/admin-events?max=100`);
  console.log(JSON.stringify({ login, admin: adminEvents }, null, 2));
} else {
  await main(process.argv[2], process.argv[3] === '--test');
}
