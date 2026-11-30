import { Module } from '@nestjs/common';
import { NetworkContextService } from './network-context.service.js';
import { SessionRiskEnrollment } from './session-risk-enrollment.service.js';

/**
 * SessionRiskEnrollment on its own, for AuthModule: it needs only Prisma
 * (global) and the network context capture, not the controllers, scheduler
 * and services of ContinuousVerificationModule.
 */
@Module({
  providers: [SessionRiskEnrollment, NetworkContextService],
  exports: [SessionRiskEnrollment],
})
export class SessionRiskEnrollmentModule {}
