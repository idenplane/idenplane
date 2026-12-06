import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { ClientAuthModule } from '../client-auth/client-auth.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { StepUpCoreModule } from '../step-up/step-up-core.module.js';
import { UserFederationModule } from '../user-federation/user-federation.module.js';
import { BackchannelLogoutModule } from '../tokens/backchannel-logout.module.js';
import { SessionRiskEnrollmentModule } from '../continuous-verification/session-risk-enrollment.module.js';
import { ServiceAccountsModule } from '../service-accounts/service-accounts.module.js';
import { AuthorizationCoreModule } from '../authorization/authorization-core.module.js';
import { TokenExchangeModule } from '../token-exchange/token-exchange.module.js';
import { NhiModule } from '../nhi/nhi.module.js';
import { EmailOtpModule } from '../auth-flow/email-otp.module.js';
import { DpopModule } from '../dpop/dpop.module.js';

@Module({
  imports: [
    ClientAuthModule,
    CustomAttributesModule,
    StepUpCoreModule,
    UserFederationModule,
    BackchannelLogoutModule,
    SessionRiskEnrollmentModule,
    // The API key grant authorizes keys through ServiceAccountsService.
    ServiceAccountsModule,
    // A client's authorization policy is checked before tokens are issued.
    AuthorizationCoreModule,
    // RFC 8693 token exchange.
    TokenExchangeModule,
    // NHI identities' API_KEY, JWT and OAUTH credentials (NhiTokenService).
    NhiModule,
    // Email codes answer the password grant's mfa_required challenge.
    EmailOtpModule,
    // DPoP proofs bind the issued tokens to the client's key (RFC 9449).
    DpopModule,
  ],
  controllers: [AuthController],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
