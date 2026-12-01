import { Global, Module } from '@nestjs/common';
import { BruteForceService } from './brute-force.service.js';
import { ThemeModule } from '../theme/theme.module.js';

// The admin endpoints live in BruteForceAdminModule.
@Global()
@Module({
  // The lockout email is a themed, localised email.
  imports: [ThemeModule],
  providers: [BruteForceService],
  exports: [BruteForceService],
})
export class BruteForceModule {}
