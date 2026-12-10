import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiOperation,
  ApiPropertyOptional,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
import { AdminScope } from '../common/decorators/admin-access.decorator.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { DataKeysService } from './data-keys.service.js';
import {
  MAX_REENCRYPT_BATCH,
  MIN_REENCRYPT_BATCH,
} from './secrets-at-rest.service.js';
import { SecretsReencryptService } from './secrets-reencrypt.service.js';
import type { ReencryptJobState } from './secrets-reencrypt.service.js';
import { PaginateList } from '../common/dto/pagination.dto.js';

/** Request shape after AdminApiKeyGuard has attached the principal. */
type AdminRequest = Request & { adminUser?: { userId: string } };

class ReencryptRequestDto {
  @ApiPropertyOptional({
    description:
      'Only count the values each key holds; write nothing. Defaults to false.',
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    description:
      'Rows of the large tables (TOTP and SMS factors, NHI keys) per transaction. Defaults to 2000.',
    minimum: MIN_REENCRYPT_BATCH,
    maximum: MAX_REENCRYPT_BATCH,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_REENCRYPT_BATCH)
  @Max(MAX_REENCRYPT_BATCH)
  batchSize?: number;
}

/**
 * The keys that encrypt stored secrets, and the job that moves every secret
 * to the active key after a rotation. Server-wide: super-admins of the
 * master realm (or the admin API key) only.
 */
@ApiTags('Secrets at rest')
@Controller('admin/secrets')
@AdminScope('global')
@ApiSecurity('admin-api-key')
export class SecretsKeysController {
  constructor(
    private readonly crypto: CryptoService,
    private readonly dataKeys: DataKeysService,
    private readonly reencryptJob: SecretsReencryptService,
  ) {}

  @Get('keys')
  @PaginateList('keys', 'dataKeys')
  @ApiOperation({
    summary: 'List the keys that encrypt stored secrets',
    description:
      'The active key, the decrypt-only keys and the KMS data keys, by key id. Never returns key material.',
  })
  @ApiResponse({ status: 200, description: 'Configured keys' })
  @ApiResponse({ status: 401, description: 'Missing or invalid credentials' })
  @ApiResponse({ status: 403, description: 'Not a server-wide admin' })
  async keys() {
    return {
      activeKeyId: this.crypto.currentKeyId,
      keys: this.crypto.describeKeys(),
      kms: this.dataKeys.describe(),
      dataKeys: await this.dataKeys.list(),
    };
  }

  @Post('reencrypt')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Re-encrypt every stored secret with the active key',
    description:
      'Starts a background job that moves every stored secret not under the active key to it, in batches; resumable (values already moved are skipped). With dryRun, only reports how many values each key holds. Follow it with GET /admin/secrets/reencrypt on any instance (the job state is in the database). The same job runs from the container with `npm run secrets:reencrypt`.',
  })
  @ApiResponse({ status: 202, description: 'Job started' })
  @ApiResponse({ status: 400, description: 'Invalid options' })
  @ApiResponse({ status: 401, description: 'Missing or invalid credentials' })
  @ApiResponse({ status: 403, description: 'Not a server-wide admin' })
  @ApiResponse({
    status: 409,
    description: 'A job is already running (on any instance)',
  })
  start(
    @Body() dto: ReencryptRequestDto,
    @Req() req: AdminRequest,
  ): Promise<ReencryptJobState> {
    return this.reencryptJob.start({
      dryRun: dto.dryRun ?? false,
      batchSize: dto.batchSize,
      startedBy: req.adminUser?.userId ?? 'admin-api-key',
    });
  }

  @Get('reencrypt')
  @ApiOperation({
    summary: 'Progress and result of the re-encryption job',
    description:
      'The same on every instance (kept in the database). status is idle, running, completed or failed (also when the instance running it stopped: start it again to finish). result.remaining lists, per table and key id, the values not yet under the active key; empty once the old keys can be removed.',
  })
  @ApiResponse({ status: 200, description: 'Job state' })
  @ApiResponse({ status: 401, description: 'Missing or invalid credentials' })
  @ApiResponse({ status: 403, description: 'Not a server-wide admin' })
  status(): Promise<ReencryptJobState> {
    return this.reencryptJob.status();
  }
}
