import { Module } from '@nestjs/common';
import { SecretsAtRestService } from './secrets-at-rest.service.js';
import { AdminEventPurgeService } from './admin-event-purge.service.js';
import { DataKeysService } from './data-keys.service.js';
import { SecretsReencryptService } from './secrets-reencrypt.service.js';
import { SecretsKeysController } from './secrets-keys.controller.js';

/**
 * Encrypts legacy plaintext secrets and checks the key, on every start;
 * installs the KMS data keys, if a KMS is configured, before that; runs the
 * re-encryption job an admin starts; removes secrets older admin events
 * recorded, once, after the start.
 */
@Module({
  controllers: [SecretsKeysController],
  providers: [
    SecretsAtRestService,
    AdminEventPurgeService,
    DataKeysService,
    SecretsReencryptService,
  ],
})
export class SecretsAtRestModule {}
