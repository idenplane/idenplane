import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { extname, join } from 'path';
import { readdir, readFile, stat, writeFile, access } from 'fs/promises';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  THEME_ASSET_EXTENSIONS,
  THEME_ASSET_MAX_BYTES,
  THEME_ASSET_MIME_TYPES,
} from './theme-asset-types.js';

export interface UploadedAsset {
  filename: string;
  originalName: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface ThemeAssetUploadResult {
  success: boolean;
  assets: UploadedAsset[];
  themeId?: string;
}

/** A stored asset, as the public route serves it. */
export interface StoredThemeAsset {
  mimeType: string;
  data: Buffer;
}

/** The name of a stored asset: what uploadAsset generates, nothing else. */
const ASSET_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

/**
 * Written to the old upload directory once its files are in the database,
 * so an instance copies them only once.
 */
export const DISK_IMPORT_MARKER = '.imported-to-database';

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Theme assets uploaded through the Admin API (logos, favicons...). They
 * are stored in the database (ThemeAsset), so every instance serves the
 * same file at `/themes/uploads/{realmId}/{filename}` (ThemeAssetsController).
 *
 * Before 0.26.0 they were written to `uploads/themes/{realmId}/` on the
 * disk of the instance that took the upload. On start, each instance copies
 * the files it finds there into the database, once (DISK_IMPORT_MARKER);
 * their URLs do not change.
 */
@Injectable()
export class ThemeUploadService implements OnModuleInit {
  private readonly logger = new Logger(ThemeUploadService.name);
  private readonly uploadsDir = join(process.cwd(), 'uploads', 'themes');

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.importDiskAssets();
    } catch (err) {
      // Never blocks the start: the next start tries again.
      this.logger.warn(
        `Could not copy theme assets from ${this.uploadsDir} into the database: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Validates a file's MIME type.
   */
  private isValidMimeType(mimeType: string): boolean {
    return Object.prototype.hasOwnProperty.call(
      THEME_ASSET_MIME_TYPES,
      mimeType,
    );
  }

  /**
   * Sanitizes a filename to prevent path traversal attacks.
   */
  private sanitizeFilename(filename: string): string {
    // Remove any path components and keep only the base filename
    const basename = filename.split('/').pop() ?? filename;
    const cleanName = basename.replace(/[^a-zA-Z0-9._-]/g, '_');
    // Limit filename length
    return cleanName.substring(0, 100);
  }

  /**
   * Uploads a theme asset (logo, favicon, etc.) and optionally associates it with a theme.
   *
   * @param realmName - The realm name (used for lookup)
   * @param fileData - Base64-encoded file data or file metadata
   * @param themeId - Optional theme ID to associate the asset with
   * @returns The result containing the uploaded asset information
   */
  async uploadAsset(
    realmName: string,
    fileData: {
      data: string;
      filename: string;
      mimeType: string;
      size?: number;
    },
    themeId?: string,
  ): Promise<UploadedAsset> {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: { id: true, name: true },
    });

    if (!realm) {
      throw new Error(`Realm '${realmName}' not found`);
    }

    // Validate MIME type
    if (!this.isValidMimeType(fileData.mimeType)) {
      throw new Error(
        `Invalid file type: ${fileData.mimeType}. Allowed types: PNG, JPEG, GIF, SVG, WebP`,
      );
    }

    // Validate file size: the declared one, and the decoded one.
    const buffer = Buffer.from(fileData.data, 'base64');
    if (
      (fileData.size && fileData.size > THEME_ASSET_MAX_BYTES) ||
      buffer.length > THEME_ASSET_MAX_BYTES
    ) {
      throw new Error(`File too large. Maximum size is 5MB`);
    }

    // Generate a unique filename to avoid collisions
    const timestamp = Date.now();
    const randomSuffix = randomBytes(4).toString('hex');
    // The extension comes from the MIME type, so drop the one in the name
    // (logo.png must not become logo.png.png).
    const sanitizedName = this.sanitizeFilename(
      fileData.filename.replace(/\.[A-Za-z0-9]{1,5}$/, ''),
    );
    const ext = THEME_ASSET_MIME_TYPES[fileData.mimeType];
    const uniqueFilename = `${timestamp}-${randomSuffix}-${sanitizedName}${ext}`;
    const mimeType = THEME_ASSET_EXTENSIONS[ext];

    await this.prisma.themeAsset.create({
      data: {
        realmId: realm.id,
        filename: uniqueFilename,
        mimeType,
        size: buffer.length,
        data: buffer,
      },
    });

    this.logger.log(
      `Asset uploaded: ${uniqueFilename} for realm ${realm.name} (theme: ${themeId ?? 'unassigned'})`,
    );

    return {
      filename: uniqueFilename,
      originalName: fileData.filename,
      mimeType: fileData.mimeType,
      size: buffer.length,
      // Served by ThemeAssetsController, from the database.
      url: `/themes/uploads/${realm.id}/${uniqueFilename}`,
    };
  }

  /**
   * Uploads multiple assets for a realm.
   *
   * @param realmName - The realm name
   * @param files - Array of file data objects
   * @param themeId - Optional theme ID to associate assets with
   * @returns Result containing all uploaded assets
   */
  async uploadMultipleAssets(
    realmName: string,
    files: Array<{
      data: string;
      filename: string;
      mimeType: string;
      size?: number;
    }>,
    themeId?: string,
  ): Promise<ThemeAssetUploadResult> {
    const assets: UploadedAsset[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        const asset = await this.uploadAsset(realmName, file, themeId);
        assets.push(asset);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${file.filename}: ${message}`);
        this.logger.warn(`Failed to upload asset ${file.filename}: ${message}`);
      }
    }

    return {
      success: errors.length === 0,
      assets,
      themeId,
    };
  }

  /**
   * Deletes an asset.
   */
  async deleteAsset(realmName: string, filename: string): Promise<boolean> {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: { id: true },
    });

    if (!realm) {
      return false;
    }

    try {
      const { count } = await this.prisma.themeAsset.deleteMany({
        where: { realmId: realm.id, filename },
      });
      if (count > 0) {
        this.logger.log(`Asset deleted: ${filename} for realm ${realmName}`);
        return true;
      }
    } catch (error) {
      this.logger.error(`Failed to delete asset ${filename}:`, error);
    }

    return false;
  }

  /**
   * Checks if an asset exists for a realm.
   */
  async assetExists(realmName: string, filename: string): Promise<boolean> {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: { id: true },
    });

    if (!realm) {
      return false;
    }

    const asset = await this.prisma.themeAsset.findUnique({
      where: { realmId_filename: { realmId: realm.id, filename } },
      select: { id: true },
    });
    return !!asset;
  }

  /** The asset the public route serves, or null. */
  async getAsset(
    realmId: string,
    filename: string,
  ): Promise<StoredThemeAsset | null> {
    if (!ASSET_FILENAME.test(filename) || !ASSET_FILENAME.test(realmId)) {
      return null;
    }
    const asset = await this.prisma.themeAsset.findUnique({
      where: { realmId_filename: { realmId, filename } },
      select: { mimeType: true, data: true },
    });
    if (!asset) return null;
    return { mimeType: asset.mimeType, data: Buffer.from(asset.data) };
  }

  /**
   * Copies the assets of the old upload directory (`uploads/themes/
   * {realmId}/{file}`) into the database, once per directory: files of
   * realms that no longer exist, of other types, too large or already
   * copied are skipped. Returns how many were copied.
   */
  async importDiskAssets(): Promise<number> {
    if (!(await pathExists(this.uploadsDir))) return 0;
    if (await pathExists(join(this.uploadsDir, DISK_IMPORT_MARKER))) return 0;

    const dirs = (await readdir(this.uploadsDir, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && ASSET_FILENAME.test(d.name))
      .map((d) => d.name);
    const realms = dirs.length
      ? await this.prisma.realm.findMany({
          where: { id: { in: dirs } },
          select: { id: true },
        })
      : [];

    let copied = 0;
    let failed = 0;
    for (const { id: realmId } of realms) {
      const dir = join(this.uploadsDir, realmId);
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const filename = entry.name;
        const mimeType =
          THEME_ASSET_EXTENSIONS[extname(filename).toLowerCase()];
        if (!entry.isFile() || !ASSET_FILENAME.test(filename) || !mimeType) {
          continue;
        }
        const path = join(dir, filename);
        try {
          if ((await stat(path)).size > THEME_ASSET_MAX_BYTES) continue;
          const data = await readFile(path);
          const { count } = await this.prisma.themeAsset.createMany({
            data: [{ realmId, filename, mimeType, size: data.length, data }],
            skipDuplicates: true,
          });
          copied += count;
        } catch (err) {
          failed += 1;
          this.logger.warn(
            `Could not copy theme asset ${realmId}/${filename} into the database: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    if (copied) {
      this.logger.log(
        `Copied ${copied} theme asset(s) from ${this.uploadsDir} into the database`,
      );
    }
    if (failed === 0) {
      try {
        await writeFile(
          join(this.uploadsDir, DISK_IMPORT_MARKER),
          `${new Date().toISOString()}\n`,
        );
      } catch {
        // A read-only directory: the next start copies nothing new anyway.
      }
    }
    return copied;
  }
}
