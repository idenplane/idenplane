import { Module } from '@nestjs/common';
import { RealmsController } from './realms.controller.js';
import { RealmsService } from './realms.service.js';
import { RealmExportService } from './realm-export.service.js';
import { RealmImportService } from './realm-import.service.js';
import { RealmSigningKeysController } from './realm-signing-keys.controller.js';
import { RealmSigningKeysService } from './realm-signing-keys.service.js';
import { SigningKeyRotationScheduler } from './signing-key-rotation.scheduler.js';
import { ThemeModule } from '../theme/theme.module.js';
import { CacheModule } from '../cache/cache.module.js';
import { CryptoModule } from '../crypto/crypto.module.js';
import { CorsModule } from '../cors/cors.module.js';

@Module({
  imports: [ThemeModule, CacheModule, CryptoModule, CorsModule],
  controllers: [RealmsController, RealmSigningKeysController],
  providers: [
    RealmsService,
    RealmExportService,
    RealmImportService,
    RealmSigningKeysService,
    SigningKeyRotationScheduler,
  ],
  // RealmImportService: instance bootstrap (BOOTSTRAP_FILE) imports realms.
  exports: [RealmsService, RealmImportService],
})
export class RealmsModule {}
