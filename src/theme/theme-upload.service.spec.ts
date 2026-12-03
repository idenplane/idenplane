import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  DISK_IMPORT_MARKER,
  ThemeUploadService,
} from './theme-upload.service.js';

describe('ThemeUploadService', () => {
  const pngBytes = Buffer.from('89504e470d0a1a0a', 'hex');
  const png = pngBytes.toString('base64');
  let dir: string;
  let cwd: string;
  let service: ThemeUploadService;
  let prisma: {
    realm: { findUnique: jest.Mock; findMany: jest.Mock };
    themeAsset: {
      create: jest.Mock;
      createMany: jest.Mock;
      deleteMany: jest.Mock;
      findUnique: jest.Mock;
    };
  };

  beforeEach(() => {
    cwd = process.cwd();
    dir = mkdtempSync(join(tmpdir(), 'theme-upload-'));
    process.chdir(dir); // the old upload directory is ./uploads/themes
    prisma = {
      realm: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'realm-uuid-1', name: 'acme' }),
        findMany: jest.fn().mockResolvedValue([{ id: 'realm-uuid-1' }]),
      },
      themeAsset: {
        create: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    service = new ThemeUploadService(prisma as never);
  });

  afterEach(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const upload = (filename: string, mimeType = 'image/png', data = png) =>
    service.uploadAsset('acme', { data, filename, mimeType });

  it('stores the file in the database, under the URL the assets route serves', async () => {
    const result = await upload('logo.png');
    expect(result.url).toBe(`/themes/uploads/realm-uuid-1/${result.filename}`);
    expect(prisma.themeAsset.create).toHaveBeenCalledWith({
      data: {
        realmId: 'realm-uuid-1',
        filename: result.filename,
        mimeType: 'image/png',
        size: pngBytes.length,
        data: pngBytes,
      },
    });
    // Nothing on this instance's disk: every instance serves it.
    expect(existsSync(join(dir, 'uploads'))).toBe(false);
  });

  it('takes the extension from the MIME type, once', async () => {
    expect((await upload('logo.png')).filename).toMatch(/-logo\.png$/);
    expect((await upload('logo.PNG')).filename).toMatch(/-logo\.png$/);
  });

  it('keeps a name that has no extension', async () => {
    expect((await upload('photo')).filename).toMatch(/-photo\.png$/);
  });

  it('refuses other types and files over 5 MB (decoded, whatever is declared)', async () => {
    await expect(upload('x.html', 'text/html')).rejects.toThrow(
      /Invalid file type/,
    );
    const big = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
    await expect(upload('big.png', 'image/png', big)).rejects.toThrow(
      /too large/,
    );
    expect(prisma.themeAsset.create).not.toHaveBeenCalled();
  });

  it('serves a stored asset, and nothing for a name it never generates', async () => {
    prisma.themeAsset.findUnique.mockResolvedValue({
      mimeType: 'image/png',
      data: new Uint8Array(pngBytes),
    });
    expect(await service.getAsset('realm-uuid-1', 'a-logo.png')).toEqual({
      mimeType: 'image/png',
      data: pngBytes,
    });
    expect(await service.getAsset('realm-uuid-1', '../x.png')).toBeNull();
    expect(await service.getAsset('..', 'a.png')).toBeNull();
  });

  it('deletes from the database', async () => {
    expect(await service.deleteAsset('acme', 'a-logo.png')).toBe(true);
    expect(prisma.themeAsset.deleteMany).toHaveBeenCalledWith({
      where: { realmId: 'realm-uuid-1', filename: 'a-logo.png' },
    });
  });

  describe('copying the old upload directory', () => {
    const uploads = () => join(dir, 'uploads', 'themes');

    beforeEach(() => {
      mkdirSync(join(uploads(), 'realm-uuid-1'), { recursive: true });
      mkdirSync(join(uploads(), 'deleted-realm'), { recursive: true });
      writeFileSync(join(uploads(), 'realm-uuid-1', '1-a-logo.png'), pngBytes);
      writeFileSync(join(uploads(), 'realm-uuid-1', 'notes.txt'), 'x');
      writeFileSync(join(uploads(), 'deleted-realm', '2-b.png'), pngBytes);
    });

    it('copies the images of existing realms once, then marks the directory', async () => {
      await service.onModuleInit();
      expect(prisma.realm.findMany).toHaveBeenCalledWith({
        where: { id: { in: expect.arrayContaining(['realm-uuid-1']) } },
        select: { id: true },
      });
      expect(prisma.themeAsset.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.themeAsset.createMany).toHaveBeenCalledWith({
        data: [
          {
            realmId: 'realm-uuid-1',
            filename: '1-a-logo.png',
            mimeType: 'image/png',
            size: pngBytes.length,
            data: pngBytes,
          },
        ],
        skipDuplicates: true,
      });
      expect(existsSync(join(uploads(), DISK_IMPORT_MARKER))).toBe(true);

      await service.onModuleInit();
      expect(prisma.themeAsset.createMany).toHaveBeenCalledTimes(1);
    });

    it('tries again at the next start when a copy failed', async () => {
      prisma.themeAsset.createMany.mockRejectedValueOnce(new Error('db down'));
      await service.onModuleInit();
      expect(existsSync(join(uploads(), DISK_IMPORT_MARKER))).toBe(false);
      await service.onModuleInit();
      expect(prisma.themeAsset.createMany).toHaveBeenCalledTimes(2);
      expect(existsSync(join(uploads(), DISK_IMPORT_MARKER))).toBe(true);
    });

    it('does nothing without an old upload directory', async () => {
      rmSync(join(dir, 'uploads'), { recursive: true, force: true });
      expect(await service.importDiskAssets()).toBe(0);
      expect(prisma.realm.findMany).not.toHaveBeenCalled();
    });
  });
});
