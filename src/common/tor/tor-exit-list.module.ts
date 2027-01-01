import { Module } from '@nestjs/common';
import { CacheModule } from '../../cache/cache.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { TorExitListService } from './tor-exit-list.service.js';

@Module({
  imports: [PrismaModule, CacheModule],
  providers: [TorExitListService],
  exports: [TorExitListService],
})
export class TorExitListModule {}
