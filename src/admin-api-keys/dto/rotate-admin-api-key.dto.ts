import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { MAX_ROTATION_GRACE_SECONDS } from '../admin-api-keys.service.js';

export class RotateAdminApiKeyDto {
  @ApiPropertyOptional({
    example: 3600,
    default: 0,
    minimum: 0,
    maximum: MAX_ROTATION_GRACE_SECONDS,
    description:
      'How long the old secret keeps working, in seconds (at most a day). 0: it stops at once.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_ROTATION_GRACE_SECONDS)
  gracePeriodSeconds?: number;
}
