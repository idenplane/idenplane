import { Module } from '@nestjs/common';
import { ClientsModule } from '../clients/clients.module.js';
import { ClientRegistrationController } from './client-registration.controller.js';
import { ClientRegistrationService } from './client-registration.service.js';
import { InitialAccessTokensController } from './initial-access-tokens.controller.js';
import { InitialAccessTokensService } from './initial-access-tokens.service.js';

/**
 * Dynamic client registration (RFC 7591), client configuration (RFC 7592)
 * and the admin API of initial access tokens.
 */
@Module({
  imports: [ClientsModule],
  controllers: [ClientRegistrationController, InitialAccessTokensController],
  providers: [ClientRegistrationService, InitialAccessTokensService],
})
export class ClientRegistrationModule {}
