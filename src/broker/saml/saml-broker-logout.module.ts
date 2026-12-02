import { Global, Module } from '@nestjs/common';
import { SamlBrokerLogoutService } from './saml-broker-logout.service.js';

/**
 * Single Logout with SAML identity providers (Idenplane as the SP). Global:
 * the places a browser SSO session starts (SessionIssuer) and ends (the
 * account sign-out, OIDC RP-initiated logout, SAML Single Logout as IdP)
 * live in modules the broker itself depends on, so they reach the service
 * without importing the broker (no module cycle). Its own dependencies
 * (Prisma, crypto, cached lookups, leader) are global too.
 */
@Global()
@Module({
  providers: [SamlBrokerLogoutService],
  exports: [SamlBrokerLogoutService],
})
export class SamlBrokerLogoutModule {}
