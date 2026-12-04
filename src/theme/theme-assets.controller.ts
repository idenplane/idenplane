import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../common/decorators/public.decorator.js';
import { ThemeUploadService } from './theme-upload.service.js';

/**
 * Serves theme assets uploaded through the Admin API, from the database,
 * so every instance answers the same (ThemeUploadService). SVG is allowed,
 * so a file opened directly could carry script: the sandbox CSP and nosniff
 * keep it inert, while <img> and CSS url() still render it. Names are
 * unique per upload, so they never change and can be cached.
 */
@ApiExcludeController()
@Controller('themes/uploads')
@SkipThrottle()
@Public()
export class ThemeAssetsController {
  constructor(private readonly uploads: ThemeUploadService) {}

  @Get(':realmId/:filename')
  async serve(
    @Param('realmId') realmId: string,
    @Param('filename') filename: string,
    @Res() res: Response,
  ): Promise<void> {
    const asset = await this.uploads.getAsset(realmId, filename);
    if (!asset) throw new NotFoundException();
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.type(asset.mimeType);
    res.send(asset.data);
  }
}
