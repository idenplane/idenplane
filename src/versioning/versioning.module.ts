import { Module } from '@nestjs/common';
import { MigrationCheckService } from './migration-check.service.js';
import { SystemVersionController } from './system-version.controller.js';

@Module({
  controllers: [SystemVersionController],
  providers: [MigrationCheckService],
  exports: [MigrationCheckService],
})
export class VersioningModule {}
