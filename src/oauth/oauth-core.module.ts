import { Module } from '@nestjs/common';
import { OAuthService } from './oauth.service.js';
import { AuthorizationCoreModule } from '../authorization/authorization-core.module.js';

/** The authorization-code service, without the authorization endpoint. */
@Module({
  // A client's authorization policy is checked before a code is issued.
  imports: [AuthorizationCoreModule],
  providers: [OAuthService],
  exports: [OAuthService],
})
export class OAuthCoreModule {}
