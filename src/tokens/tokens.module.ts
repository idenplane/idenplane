import { Module } from '@nestjs/common';
import { TokensController } from './tokens.controller.js';
import { TokensService } from './tokens.service.js';
import { TokenBlacklistService } from './token-blacklist.service.js';
import { BackchannelLogoutModule } from './backchannel-logout.module.js';
import { ClientAuthModule } from '../client-auth/client-auth.module.js';
import { CustomAttributesModule } from '../custom-attributes/custom-attributes.module.js';
import { DpopModule } from '../dpop/dpop.module.js';
import { ThemeRenderingModule } from '../theme/theme.module.js';

@Module({
  imports: [
    ClientAuthModule,
    CustomAttributesModule,
    BackchannelLogoutModule,
    // UserInfo takes DPoP-bound tokens with their proofs (RFC 9449 §7).
    DpopModule,
    ThemeRenderingModule,
  ],
  controllers: [TokensController],
  providers: [TokensService, TokenBlacklistService],
  exports: [TokensService, TokenBlacklistService, BackchannelLogoutModule],
})
export class TokensModule {}
