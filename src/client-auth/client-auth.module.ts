import { Module } from '@nestjs/common';
import { ClientSecretModule } from '../clients/client-secret.module.js';
import { MtlsModule } from '../mtls/mtls.module.js';
import { ClientAuthenticator } from './client-authenticator.js';
import { ClientCertificateResolverRegistry } from './client-certificate-resolver.js';
import { ClientTableCertificateResolver } from './client-table-certificate.resolver.js';
import { CertificateAuthFailureBudget } from './certificate-auth-failure-budget.js';
import { ClientAssertionReplayCache } from './client-assertion-replay.js';
import { ClientJwksService } from './client-jwks.service.js';
import { PkiPathValidator } from './pki-path-validator.js';
import { TlsTrustStore } from './tls-trust-store.js';

/**
 * OAuth client authentication for every endpoint that needs it, including
 * RFC 8705 certificate authentication and RFC 7523 private_key_jwt. Re-exports {@link MtlsModule} so a
 * controller can read the presented certificate.
 */
@Module({
  imports: [ClientSecretModule, MtlsModule],
  providers: [
    ClientAuthenticator,
    ClientCertificateResolverRegistry,
    ClientTableCertificateResolver,
    CertificateAuthFailureBudget,
    ClientJwksService,
    ClientAssertionReplayCache,
    PkiPathValidator,
    TlsTrustStore,
  ],
  exports: [
    ClientAuthenticator,
    ClientCertificateResolverRegistry,
    PkiPathValidator,
    TlsTrustStore,
    MtlsModule,
    // The NHI JWT grant verifies its assertions with these.
    ClientJwksService,
    ClientAssertionReplayCache,
  ],
})
export class ClientAuthModule {}
