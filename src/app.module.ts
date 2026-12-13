import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { normalizeBaseUrl } from './common/http/base-url.config.js';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { throttlerOptions } from './common/throttler/throttler-options.js';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { join } from 'path';
import { loggerParams } from './common/logging/startup-logger.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { CryptoModule } from './crypto/crypto.module.js';
import { SecretsAtRestModule } from './secrets-at-rest/secrets-at-rest.module.js';
import { RealmsModule } from './realms/realms.module.js';
import { SetupWizardModule } from './setup-wizard/setup-wizard.module.js';
import { InstanceBootstrapModule } from './bootstrap/instance-bootstrap.module.js';
import { UsersModule } from './users/users.module.js';
import { ClientsModule } from './clients/clients.module.js';
import { ClientRegistrationModule } from './client-registration/client-registration.module.js';
import { MtlsAdminModule } from './mtls-admin/mtls-admin.module.js';
import { RolesModule } from './roles/roles.module.js';
import { AuthModule } from './auth/auth.module.js';
import { OAuthModule } from './oauth/oauth.module.js';
import { TokensModule } from './tokens/tokens.module.js';
import { WellKnownModule } from './well-known/well-known.module.js';
import { ScopesModule } from './scopes/scopes.module.js';
import { LoginModule } from './login/login.module.js';
import { IdentityProvidersModule } from './identity-providers/identity-providers.module.js';
import { BrokerModule } from './broker/broker.module.js';
import { SamlBrokerLogoutModule } from './broker/saml/saml-broker-logout.module.js';
import { ConsentModule } from './consent/consent.module.js';
import { GroupsModule } from './groups/groups.module.js';
import { SessionsModule } from './sessions/sessions.module.js';
import { EmailModule } from './email/email.module.js';
import { VerificationModule } from './verification/verification.module.js';
import { AccountModule } from './account/account.module.js';
import { PasswordPolicyModule } from './password-policy/password-policy.module.js';
import { BruteForceModule } from './brute-force/brute-force.module.js';
import { BruteForceAdminModule } from './brute-force/brute-force-admin.module.js';
import { MfaModule } from './mfa/mfa.module.js';
import { AdminAuthModule } from './admin-auth/admin-auth.module.js';
import { ClientScopesModule } from './client-scopes/client-scopes.module.js';
import { DeviceModule } from './device/device.module.js';
import { HealthModule } from './health/health.module.js';
import { EventsModule } from './events/events.module.js';
import { MetricsModule } from './metrics/metrics.module.js';
import { TracingModule } from './tracing/tracing.module.js';
import { UserFederationModule } from './user-federation/user-federation.module.js';
import { SamlModule } from './saml/saml.module.js';
import { ThemeModule } from './theme/theme.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { ImpersonationModule } from './impersonation/impersonation.module.js';
import { StatsModule } from './stats/stats.module.js';
import { UsageModule } from './usage/usage.module.js';
import { RedisModule } from './redis/redis.module.js';
import { RedisService } from './redis/redis.service.js';
import { CacheModule } from './cache/cache.module.js';
import { WebAuthnModule } from './webauthn/webauthn.module.js';
import { AuthorizationModule } from './authorization/authorization.module.js';
import { CustomAttributesModule } from './custom-attributes/custom-attributes.module.js';
import { SmsModule } from './sms/sms.module.js';
import { PluginsModule } from './plugins/plugins.module.js';
import { AuthFlowModule } from './auth-flow/auth-flow.module.js';
import { VersioningModule } from './versioning/versioning.module.js';
import { StepUpModule } from './step-up/step-up.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { RiskAssessmentModule } from './risk-assessment/risk-assessment.module.js';
import { MigrationModule } from './migration/migration.module.js';
import { MagicLinkModule } from './magic-link/magic-link.module.js';
import { CorsModule } from './cors/cors.module.js';
import { ServiceAccountsModule } from './service-accounts/service-accounts.module.js';
import { RegistrationModule } from './registration/registration.module.js';
import { ScimModule } from './scim/scim.module.js';
import { NhiModule } from './nhi/nhi.module.js';
import { ContinuousVerificationModule } from './continuous-verification/continuous-verification.module.js';
import { UpgradeModule } from './upgrade/upgrade.module.js';
import { ProxyAuthModule } from './proxy-auth/proxy-auth.module.js';
import { AdminApiKeyGuard } from './common/guards/admin-api-key.guard.js';
import { AdminAuthorizationGuard } from './common/guards/admin-authorization.guard.js';
import { AdminRbacModule } from './admin-rbac/admin-rbac.module.js';
import { AdminApiKeysModule } from './admin-api-keys/admin-api-keys.module.js';
import { AdminEventInterceptor } from './events/admin-event.interceptor.js';
import { MetricsInterceptor } from './metrics/metrics.interceptor.js';

@Module({
  imports: [
    // The protocol endpoints every client and resource server calls first:
    // Express tries routes in the order they were registered, and Nest
    // registers a module's routes in the order modules are imported, so
    // these are matched before the hundreds of admin routes. No other route
    // can match their paths, so the order changes speed only. The browser
    // sign-in endpoints come next.
    WellKnownModule,
    TokensModule,
    AuthModule,
    StepUpModule,
    OAuthModule,
    LoginModule,
    WebAuthnModule,
    ConfigModule.forRoot({ isGlobal: true, validate: normalizeBaseUrl }),
    LoggerModule.forRoot(loggerParams()),
    // Counted in Redis when REDIS_URL is set, else in memory; see the function.
    ThrottlerModule.forRootAsync({
      inject: [RedisService],
      useFactory: throttlerOptions,
    }),
    ScheduleModule.forRoot(),
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, 'admin-ui'),
      serveRoot: '/console',
    }),
    RedisModule,
    CacheModule,
    PrismaModule,
    CryptoModule,
    SecretsAtRestModule,
    EmailModule,
    SmsModule,
    VerificationModule,
    PasswordPolicyModule,
    BruteForceModule,
    BruteForceAdminModule,
    MfaModule,
    AdminAuthModule,
    AdminRbacModule,
    AdminApiKeysModule,
    RealmsModule,
    SetupWizardModule,
    InstanceBootstrapModule,
    UsersModule,
    ClientsModule,
    ClientRegistrationModule,
    MtlsAdminModule,
    RolesModule,
    ScopesModule,
    ConsentModule,
    GroupsModule,
    SessionsModule,
    IdentityProvidersModule,
    BrokerModule,
    SamlBrokerLogoutModule,
    AccountModule,
    ClientScopesModule,
    DeviceModule,
    HealthModule,
    EventsModule,
    MetricsModule,
    TracingModule,
    UserFederationModule,
    SamlModule,
    ThemeModule,
    WebhooksModule,
    RateLimitModule,
    ImpersonationModule,
    StatsModule,
    UsageModule,
    AuthorizationModule,
    CustomAttributesModule,
    PluginsModule,
    AuthFlowModule,
    VersioningModule,
    OrganizationsModule,
    RiskAssessmentModule,
    MigrationModule,
    MagicLinkModule,
    CorsModule,
    ServiceAccountsModule,
    RegistrationModule,
    ScimModule,
    NhiModule,
    ContinuousVerificationModule,
    UpgradeModule,
    ProxyAuthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AdminApiKeyGuard },
    // Authorization runs after authentication: global guards run in order.
    { provide: APP_GUARD, useClass: AdminAuthorizationGuard },
    { provide: APP_INTERCEPTOR, useClass: AdminEventInterceptor },
    { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
  ],
})
export class AppModule {}
