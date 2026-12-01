import { Module } from '@nestjs/common';
import { AuthorizationController } from './authorization.controller.js';
import { AuthzDecisionController } from './authz-decision.controller.js';
import { AuthorizationCoreModule } from './authorization-core.module.js';
import { CacheModule } from '../cache/cache.module.js';
import { ClientAuthModule } from '../client-auth/client-auth.module.js';
import { TokensModule } from '../tokens/tokens.module.js';

@Module({
  imports: [
    CacheModule,
    AuthorizationCoreModule,
    // The decision API authenticates its caller as the token endpoint does
    // and checks the user's token as introspection does.
    ClientAuthModule,
    TokensModule,
  ],
  controllers: [AuthorizationController, AuthzDecisionController],
  exports: [AuthorizationCoreModule],
})
export class AuthorizationModule {}
