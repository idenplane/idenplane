import { Module } from '@nestjs/common';
import { TokensModule } from '../tokens/tokens.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { TokenExchangeService } from './token-exchange.service.js';

/** RFC 8693 token exchange, served by the token endpoint (AuthService). */
@Module({
  // The revocation list of access tokens, and the users' attribute claims.
  imports: [TokensModule, CustomAttributesModule],
  providers: [TokenExchangeService],
  exports: [TokenExchangeService],
})
export class TokenExchangeModule {}
