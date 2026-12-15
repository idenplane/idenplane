import { AdminRbacModule } from '../admin-rbac/admin-rbac.module.js';
import { Module } from '@nestjs/common';
import { OAuthService } from './oauth.service.js';
import { PushedAuthorizationService } from './par.service.js';
import { AuthorizationCoreModule } from '../authorization/authorization-core.module.js';

/** The authorization-code service, without the authorization endpoint. */
@Module({
  // A client's authorization policy is checked before a code is issued.
  imports: [AuthorizationCoreModule, AdminRbacModule],
  // Pushed authorization requests (RFC 9126): a client that requires them
  // gets a code only for a pushed request.
  providers: [OAuthService, PushedAuthorizationService],
  exports: [OAuthService, PushedAuthorizationService],
})
export class OAuthCoreModule {}
