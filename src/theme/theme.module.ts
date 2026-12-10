import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ThemeService } from './theme.service.js';
import { ThemePreviewService } from './theme-preview.service.js';
import { ThemeTemplateService } from './theme-template.service.js';
import { ThemeMessageService } from './theme-message.service.js';
import { ThemeRenderService } from './theme-render.service.js';
import { ThemeEmailService } from './theme-email.service.js';
import { ThemeUploadService } from './theme-upload.service.js';
import { I18nService } from './i18n.service.js';
import { ThemeController } from './theme.controller.js';
import { ThemeAssetsController } from './theme-assets.controller.js';
import { PluginThemeService } from './plugin-theme.service.js';

// Protocol handlers can render pages without registering the theme routes.
@Module({
  imports: [PrismaModule],
  providers: [
    ThemeService,
    ThemeTemplateService,
    ThemeMessageService,
    ThemeRenderService,
    I18nService,
  ],
  exports: [
    ThemeService,
    ThemeTemplateService,
    ThemeMessageService,
    ThemeRenderService,
    I18nService,
  ],
})
export class ThemeRenderingModule {}

@Module({
  imports: [PrismaModule, ThemeRenderingModule],
  controllers: [ThemeController, ThemeAssetsController],
  providers: [
    ThemePreviewService,
    ThemeEmailService,
    ThemeUploadService,
    PluginThemeService,
  ],
  exports: [
    ThemeRenderingModule,
    ThemePreviewService,
    ThemeEmailService,
    ThemeUploadService,
  ],
})
export class ThemeModule {}
