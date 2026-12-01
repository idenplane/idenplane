import { spawn, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'ldapts';

/**
 * A real OpenLDAP server (slapd) for the LDAP federation e2e tests, started
 * on a free loopback port with an empty mdb database under a temp directory.
 *
 * Needs the `slapd` package (Debian/Ubuntu: /usr/sbin/slapd, schemas in
 * /etc/ldap/schema, modules in /usr/lib/ldap). `findSlapd()` returns null
 * without it, and the spec skips, unless REQUIRE_LDAP=1 (CI) makes it fail.
 *
 * The `cn=sync` service account may get at most 3 entries per search
 * (size.soft=size.hard=3, size.prtotal=unlimited): an unpaged search of more
 * users fails with sizeLimitExceeded, a paged one with pages of 3 or fewer
 * reads them all. That is how the tests prove the sync pages.
 */
export const SUFFIX = 'dc=example,dc=test';
export const ROOT_DN = `cn=admin,${SUFFIX}`;
export const ROOT_PW = 'root-test-pw';
export const SYNC_DN = `cn=sync,${SUFFIX}`;
export const SYNC_PW = 'sync-test-pw';
export const SYNC_SIZE_LIMIT = 3;

export function findSlapd(): string | null {
  const candidates = [
    process.env['SLAPD_PATH'],
    '/usr/sbin/slapd',
    '/usr/local/libexec/slapd',
    '/usr/libexec/slapd',
  ].filter((p): p is string => !!p);
  return candidates.find((p) => existsSync(p)) ?? null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export interface Slapd {
  url: string;
  /** A client bound as the root DN, to set up and change the directory. */
  admin(): Promise<Client>;
  stop(): Promise<void>;
}

export async function startSlapd(binary: string): Promise<Slapd> {
  const dir = mkdtempSync(join(tmpdir(), 'idenplane-slapd-'));
  mkdirSync(join(dir, 'data'));
  const schemaDir = process.env['SLAPD_SCHEMA_DIR'] ?? '/etc/ldap/schema';
  const moduleDir = process.env['SLAPD_MODULE_DIR'] ?? '/usr/lib/ldap';
  const conf = [
    ...['core', 'cosine', 'inetorgperson', 'nis'].map(
      (s) => `include ${schemaDir}/${s}.schema`,
    ),
    existsSync(join(moduleDir, 'back_mdb.so')) ||
    existsSync(join(moduleDir, 'back_mdb.la'))
      ? `modulepath ${moduleDir}\nmoduleload back_mdb`
      : '',
    `pidfile ${dir}/slapd.pid`,
    'database mdb',
    `suffix "${SUFFIX}"`,
    `rootdn "${ROOT_DN}"`,
    `rootpw ${ROOT_PW}`,
    `directory ${dir}/data`,
    'maxsize 10485760',
    `limits dn.exact="${SYNC_DN}" size.soft=${SYNC_SIZE_LIMIT} size.hard=${SYNC_SIZE_LIMIT} size.prtotal=unlimited`,
    'access to attrs=userPassword by self write by anonymous auth by * none',
    'access to * by * read',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'slapd.conf'), conf);

  const port = await freePort();
  const url = `ldap://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(
    binary,
    ['-f', join(dir, 'slapd.conf'), '-h', `${url}/`, '-d', '0'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));

  const admin = async () => {
    const client = new Client({ url, timeout: 5000, connectTimeout: 2000 });
    await client.bind(ROOT_DN, ROOT_PW);
    return client;
  };

  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`slapd exited (${child.exitCode}): ${stderr}`);
    }
    try {
      const c = await admin();
      await c.unbind();
      break;
    } catch {
      if (Date.now() > deadline) {
        child.kill('SIGKILL');
        throw new Error(`slapd did not start: ${stderr}`);
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  return {
    url,
    admin,
    stop: async () => {
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
          child.kill('SIGTERM');
          setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 5000).unref();
        });
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
