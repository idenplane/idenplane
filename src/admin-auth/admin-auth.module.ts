import { ConnectedAppsController } from './connected-apps.controller.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { Global, Module } from '@nestjs/common';
import { TokensModule } from '../tokens/tokens.module.js';
import { DelegatedAdminService } from './delegated-admin.service.js';
import { AdminAuthService } from './admin-auth.service.js';
import { AdminAuthController } from './admin-auth.controller.js';
import { AdminSeedService } from './admin-seed.service.js';
import { AdminRolesGuard } from '../common/guards/admin-roles.guard.js';
import { MtlsModule } from '../mtls/mtls.module.js';
import { AdminRbacModule } from '../admin-rbac/admin-rbac.module.js';
import { AdminMfaModule } from '../admin-mfa/admin-mfa.module.js';

@Global()
@Module({
  // MtlsModule: a certificate-bound admin token needs the presented certificate.
  // AdminRbacModule: who-am-I reads the admin's roles and realm scope.
  // AdminMfaModule: the second factor of a console sign-in.
  imports: [
    MtlsModule,
    AdminRbacModule,
    AdminMfaModule,
    TokensModule,
    SessionsModule,
  ],
  controllers: [AdminAuthController, ConnectedAppsController],
  providers: [
    AdminAuthService,
    AdminSeedService,
    AdminRolesGuard,
    DelegatedAdminService,
  ],
  exports: [AdminAuthService, AdminRolesGuard, DelegatedAdminService],
})
export class AdminAuthModule {}
