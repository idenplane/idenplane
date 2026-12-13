import { execFile, spawn } from 'child_process';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { promisify } from 'util';
import { restoreSchema } from './restore-schema.js';

jest.mock('child_process', () => {
  const { promisify } = jest.requireActual<typeof import('util')>('util');
  const execFile = Object.assign(jest.fn(), { [promisify.custom]: jest.fn() });
  return { execFile, spawn: jest.fn() };
});

describe('restoreSchema', () => {
  function wireChildren(exitCode: number) {
    const archive = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: jest.fn(),
    });
    const stdin = new PassThrough();
    const psql = Object.assign(new EventEmitter(), {
      stdin,
      kill: jest.fn(),
    });
    let script = '';
    stdin.setEncoding('utf8').on('data', (chunk: string) => {
      script += chunk;
    });
    const done = new Promise((resolve) => {
      stdin.once('close', resolve);
    });
    jest.mocked(spawn).mockReturnValue(archive as never);
    jest
      .mocked(promisify(execFile))
      .mockReturnValue(Object.assign(done, { child: psql }) as never);
    const running = restoreSchema(
      'pg_restore',
      'psql',
      ['-d', 'idenplane'],
      '/backups/db.dump',
      {},
    );
    archive.stdout.end('CREATE TABLE public.restored (id int);\n');
    archive.stderr.end(exitCode ? 'archive read failed' : '');
    archive.emit('close', exitCode);
    return { running, sql: () => script };
  }

  it('resets the application schema and restores the audit table before committing', async () => {
    const { running, sql } = wireChildren(0);
    await running;
    expect(spawn).toHaveBeenCalledWith(
      'pg_restore',
      expect.arrayContaining(['--clean', '--file=-', '/backups/db.dump']),
      expect.any(Object),
    );
    expect(sql()).toMatch(
      /BEGIN;[\s\S]+ALTER TABLE public\.upgrade_audit_log SET SCHEMA[\s\S]+DROP SCHEMA public CASCADE;[\s\S]+CREATE TABLE public\.restored[\s\S]+upgrade_audit_log SET SCHEMA public;[\s\S]+COMMIT;/,
    );
  });

  it('never sends COMMIT if pg_restore fails after generating SQL', async () => {
    const { running, sql } = wireChildren(1);
    await expect(running).rejects.toThrow('archive read failed');
    expect(sql()).not.toContain('COMMIT;');
  });
});
