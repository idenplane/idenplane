import { execFile, spawn } from 'child_process';
import { EventEmitter } from 'events';
import { readFileSync } from 'fs';
import { PassThrough } from 'stream';
import { promisify } from 'util';
import { restoreSchema } from './restore-schema.js';
import { readRestoreInventory } from './restore-objects.js';

jest.mock('child_process', () => {
  const { promisify } = jest.requireActual<typeof import('util')>('util');
  const execFile = Object.assign(jest.fn(), { [promisify.custom]: jest.fn() });
  return { execFile, spawn: jest.fn() };
});

const toc = `; Archive created
4; 2615 2200 SCHEMA - public db_owner
5; 1259 18901 TABLE public restored restore_role
6; 1255 18903 FUNCTION public search_items(integer, text) restore_role
7; 0 18901 TABLE DATA public restored restore_role
8; 1259 18911 TABLE reporting data report_role
`;

describe('restoreSchema', () => {
  const originalEnv = process.env;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      PG_RESTORE_TIMEOUT_MS: '90000',
      PG_TOOLS_TIMEOUT_MS: '8000',
      PG_RESTORE_LOCK_TIMEOUT_MS: '3500',
    };
  });
  afterEach(() => {
    process.env = originalEnv;
  });

  function wireChildren(
    outcome: 'success' | 'badArchive' | 'sqlError' | 'timeout',
  ) {
    const archive = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: jest.fn(() => {
        archive.stdout.end();
        archive.emit('close', null, 'SIGKILL');
      }),
    });
    const stdin = new PassThrough();
    const psql = { stdin, kill: jest.fn() };
    let script = '';
    let selected = '';
    stdin.setEncoding('utf8').on('data', (chunk: string) => {
      script += chunk;
    });
    const done = new Promise((resolve, reject) => {
      stdin.once('close', () => {
        if (outcome === 'sqlError') {
          setImmediate(() =>
            reject(
              Object.assign(new Error('psql exited with code 3'), {
                stderr: 'ERROR: must be owner of table restored',
              }),
            ),
          );
        } else {
          resolve(undefined);
        }
      });
    });

    jest.mocked(spawn).mockImplementationOnce((_tool, args) => {
      const flags = args as string[];
      selected = readFileSync(flags[flags.indexOf('--use-list') + 1], 'utf8');
      return archive as never;
    });
    jest
      .mocked(promisify(execFile))
      .mockResolvedValueOnce({ stdout: toc, stderr: '' })
      .mockImplementationOnce(() => {
        setImmediate(() => {
          if (outcome === 'sqlError') {
            archive.stdout.end('SET lock_timeout = 0;\n');
            archive.emit('close', 0, null);
            stdin.destroy(
              Object.assign(new Error('broken pipe'), { code: 'EPIPE' }),
            );
            return;
          }
          archive.stdout.write('SET statement_timeout = 0;\nSET lock_');
          archive.stdout.write('timeout = 0;\n');
          if (outcome === 'timeout') return;
          archive.stdout.end('CREATE TABLE public.restored (id int);\n');
          const code = outcome === 'badArchive' ? 1 : 0;
          if (code) archive.stderr.write('archive read failed');
          archive.emit('close', code, null);
        });
        return Object.assign(done, { child: psql }) as never;
      });

    const running = restoreSchema(
      'pg_restore',
      'psql',
      ['-d', 'idenplane'],
      '/backups/db.dump',
      {},
    );
    return {
      running,
      sql: () => script,
      selected: () => selected,
      archive,
      psql,
    };
  }

  it('prunes only role-owned, non-archived objects without dropping the schema or audit table', async () => {
    const { running, sql, selected } = wireChildren('success');
    await running;
    expect(spawn).toHaveBeenCalledWith(
      'pg_restore',
      expect.arrayContaining([
        '--clean',
        '--if-exists',
        '--schema=public',
        '--file=-',
        '/backups/db.dump',
      ]),
      expect.objectContaining({ killSignal: 'SIGKILL' }),
    );
    expect(selected()).not.toContain('SCHEMA - public');
    expect(selected()).toContain('TABLE DATA public restored');
    expect(sql()).toContain("SET LOCAL lock_timeout = '3500ms';");
    expect(sql().match(/SET LOCAL lock_timeout/g)).toHaveLength(2);
    expect(sql()).not.toContain('SET lock_timeout = 0');
    expect(sql()).toContain(
      'o.owner = (SELECT oid FROM pg_roles WHERE rolname = current_user)',
    );
    expect(sql()).toContain("c.relname <> 'upgrade_audit_log'");
    expect(sql()).toContain('AND NOT EXISTS');
    expect(sql()).toContain("format('DROP %s IF EXISTS %s RESTRICT'");
    expect(sql()).not.toMatch(/DROP SCHEMA|CASCADE/);
    expect(sql()).toMatch(
      /BEGIN;[\s\S]+CREATE TABLE public\.restored.+\nCOMMIT;/,
    );
    expect(promisify(execFile)).toHaveBeenNthCalledWith(
      1,
      'pg_restore',
      ['--list', '/backups/db.dump'],
      expect.objectContaining({ timeout: 8000, killSignal: 'SIGKILL' }),
    );
    expect(promisify(execFile)).toHaveBeenNthCalledWith(
      2,
      'psql',
      expect.any(Array),
      expect.objectContaining({ timeout: 90000, killSignal: 'SIGKILL' }),
    );
  });

  it('matches only top-level application objects and refuses an archive containing the audit log', () => {
    expect(readRestoreInventory(toc)).toEqual([
      'TABLE public restored restore_role',
      'FUNCTION public search_items(integer, text) restore_role',
    ]);
    expect(() =>
      readRestoreInventory(
        toc + '9; 1259 18912 TABLE public upgrade_audit_log restore_role\n',
      ),
    ).toThrow('includes upgrade_audit_log');
  });

  it('never sends COMMIT if pg_restore fails after generating SQL', async () => {
    const { running, sql } = wireChildren('badArchive');
    await expect(running).rejects.toThrow('archive read failed');
    expect(sql()).not.toContain('COMMIT;');
  });

  it('reports the SQL error after psql breaks the input pipe', async () => {
    const { running, psql } = wireChildren('sqlError');
    await expect(running).rejects.toThrow(
      'ERROR: must be owner of table restored',
    );
    await expect(running).rejects.toHaveProperty(
      'cause',
      expect.objectContaining({ code: 'EPIPE' }),
    );
    expect(psql.kill).not.toHaveBeenCalled();
  });

  it('kills pg_restore on timeout without sending COMMIT', async () => {
    process.env.PG_RESTORE_TIMEOUT_MS = '25';
    const { running, sql, archive } = wireChildren('timeout');
    await expect(running).rejects.toThrow('pg_restore timed out after 25 ms');
    expect(archive.kill).toHaveBeenCalledWith('SIGKILL');
    expect(sql()).not.toContain('COMMIT;');
  });
});
