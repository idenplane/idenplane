import { Module } from '@nestjs/common';
import { IdentityProvidersController } from './identity-providers.controller.js';
import { IdentityProvidersService } from './identity-providers.service.js';
import { IdpMappersController } from './idp-mappers.controller.js';
import { IdpMappersService } from './idp-mappers.service.js';

@Module({
  controllers: [IdentityProvidersController, IdpMappersController],
  providers: [IdentityProvidersService, IdpMappersService],
  exports: [IdentityProvidersService],
})
export class IdentityProvidersModule {}
