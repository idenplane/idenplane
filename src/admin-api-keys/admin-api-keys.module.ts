import { Global, Module } from '@nestjs/common';
import { AdminApiKeysService } from './admin-api-keys.service.js';
import { AdminApiKeysController } from './admin-api-keys.controller.js';

/**
 * Scoped admin API keys. Global: AdminApiKeyGuard, which authenticates them,
 * is also used through `@UseGuards` in other modules.
 */
@Global()
@Module({
  controllers: [AdminApiKeysController],
  providers: [AdminApiKeysService],
  exports: [AdminApiKeysService],
})
export class AdminApiKeysModule {}
