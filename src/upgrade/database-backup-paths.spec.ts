import { execFile } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { DatabaseBackupService } from './database-backup.service.js';
import { restoreSchema } from './restore-schema.js';

jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('./restore-schema.js', () => ({ restoreSchema: jest.fn() }));

describe('backup paths on disk', () => {
  const archive = 'idenplane-backup-2026-12-13T15-20-00-000Z-pre-upgrade.dump';
  const contents = Buffer.alloc(2048, 'x');
  let dir: string;
  let root: string;
  let outside: string;
  let service: DatabaseBackupService;
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(tmpdir(), 'idenplane-paths-')),
    );
    root = fs.mkdirSync(path.join(dir, 'backups'), { recursive: true })!;
    outside = fs.mkdirSync(path.join(dir, 'backups-other'), {
      recursive: true,
    })!;
    fs.writeFileSync(path.join(root, archive), contents);
    fs.writeFileSync(path.join(outside, archive), contents);
    fs.writeFileSync(path.join(root, 'manual.dump'), contents);
    process.env = { ...originalEnv, BACKUP_DIR: root };
    service = new DatabaseBackupService();
  });

  afterEach(() => {
    process.env = originalEnv;
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('accepts a managed archive inside BACKUP_DIR by name or absolute path', async () => {
    const inside = path.join(root, archive);
    expect((await service.restoreBackup(archive)).success).toBe(true);
    expect((await service.restoreBackup(inside)).success).toBe(true);
    expect(restoreSchema).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      expect.any(Array),
      inside,
      expect.any(Object),
      undefined,
    );
    expect(service.listBackups().map((backup) => backup.filename)).toEqual([
      archive,
    ]);
  });

  it('rejects parent segments, absolute paths outside BACKUP_DIR, and arbitrary .dump files', async () => {
    for (const input of [
      `..${path.sep}backups-other${path.sep}${archive}`,
      `${root}${path.sep}..${path.sep}backups${path.sep}${archive}`,
      path.join(outside, archive),
      path.join(root, 'manual.dump'),
    ]) {
      expect((await service.restoreBackup(input)).success).toBe(false);
      expect(await service.verifyBackup(input)).toBe(false);
      expect(service.checksum(input)).toBeUndefined();
    }
    expect(restoreSchema).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  it('rejects archive and partial-file symlinks that lead outside BACKUP_DIR', async () => {
    const external = path.join(outside, archive);
    const symbolicArchive = path.join(
      root,
      archive.replace('-pre-upgrade', '-linked'),
    );
    fs.symlinkSync(external, symbolicArchive, 'file');
    fs.symlinkSync(external, `${symbolicArchive}.partial`, 'file');

    expect((await service.restoreBackup(symbolicArchive)).success).toBe(false);
    expect(await service.verifyBackup(symbolicArchive)).toBe(false);
    expect(service.checksum(symbolicArchive)).toBeUndefined();
    expect(service.listBackups().map((backup) => backup.filename)).toEqual([
      archive,
    ]);
    service.cleanupPartialBackups();
    expect(fs.readFileSync(external)).toEqual(contents);
    expect(execFile).not.toHaveBeenCalled();
    expect(restoreSchema).not.toHaveBeenCalled();
  });

  it('refuses to start a dump if the partial filename already points outside BACKUP_DIR', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-13T15:20:00.000Z') });
    try {
      const external = path.join(outside, archive);
      fs.symlinkSync(external, path.join(root, `${archive}.partial`), 'file');
      expect((await service.createBackup('pre-upgrade')).success).toBe(false);
      expect(execFile).not.toHaveBeenCalled();
      expect(fs.readFileSync(external)).toEqual(contents);
    } finally {
      jest.useRealTimers();
    }
  });
});
