import { Module } from '@nestjs/common';
import { ClientAuthModule } from '../client-auth/client-auth.module.js';
import { DpopService } from './dpop.service.js';

/**
 * DPoP proof validation (RFC 9449) for the token endpoint and the resource
 * endpoints. The `jti` replay check shares the private_key_jwt store of
 * {@link ClientAuthModule}.
 */
@Module({
  imports: [ClientAuthModule],
  providers: [DpopService],
  exports: [DpopService],
})
export class DpopModule {}
