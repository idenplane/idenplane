import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  DEFAULT_INITIAL_ACCESS_TOKEN_SECONDS,
  MAX_INITIAL_ACCESS_TOKEN_SECONDS,
  MAX_INITIAL_ACCESS_TOKEN_USES,
} from '../initial-access-tokens.service.js';

/** POST /admin/realms/{realm}/clients-initial-access (Keycloak's body). */
export class CreateInitialAccessTokenDto {
  @ApiPropertyOptional({
    default: DEFAULT_INITIAL_ACCESS_TOKEN_SECONDS,
    minimum: 60,
    maximum: MAX_INITIAL_ACCESS_TOKEN_SECONDS,
    description:
      'How many seconds the token can be used for, from now (60 seconds to 30 days; default a day).',
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(MAX_INITIAL_ACCESS_TOKEN_SECONDS)
  expiration?: number;

  @ApiPropertyOptional({
    default: 1,
    minimum: 1,
    maximum: MAX_INITIAL_ACCESS_TOKEN_USES,
    description: 'How many clients can be registered with the token.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_INITIAL_ACCESS_TOKEN_USES)
  count?: number;
}
