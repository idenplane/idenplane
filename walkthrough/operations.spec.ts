import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

const run = promisify(execFile);

test('14. The installed service is ready and the app user can write a database backup', async ({ page }) => {
  for (const endpoint of ['/health', '/health/ready']) {
    const response = await page.goto(endpoint);
    expect(response?.ok(), `An operator gets a successful response from ${endpoint}`).toBe(true);
    expect(await response!.json(), `An operator sees healthy status at ${endpoint}`).toMatchObject({ status: 'ok' });
  }

  const compose = (args: string[]) => run('docker', [
    'compose', '-f', 'docker-compose.yml', '-f', 'walkthrough/compose.mail.yml',
    'exec', '-T', 'app', ...args,
  ], { cwd: resolve(__dirname, '..'), timeout: 25_000 });
  const writable = await compose(['sh', '-ec', 'id -un; test -w "$BACKUP_DIR" && echo writable || echo read-only']);
  expect(writable.stdout.trim().split('\n'), 'The app runs as node and can write to its mounted backup directory')
    .toEqual(['node', 'writable']);

  const backup = await compose(['sh', '-ec', [
    'archive="$BACKUP_DIR/idenplane-walkthrough.dump"',
    'trap \'rm -f "$archive"\' EXIT',
    '/usr/libexec/postgresql16/pg_dump -Fc "$DATABASE_URL" -f "$archive"',
    'test -s "$archive"',
    '/usr/libexec/postgresql16/pg_restore -l "$archive"',
  ].join('\n')]);
  for (const table of ['_prisma_migrations', 'realms', 'users', 'encryption_key_check']) {
    expect(backup.stdout, `The operator finds ${table} in the nonempty archive’s table of contents`)
      .toContain(`TABLE DATA public ${table} `);
  }
});
