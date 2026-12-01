import {
  IsString,
  IsOptional,
  IsArray,
  IsDateString,
  IsInt,
  Min,
  IsBoolean,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIpRange } from './is-ip-range.decorator.js';

/**
 * Changes an API key's name and restrictions. Fields left out keep their
 * value; `null` clears a nullable one (`name`, `expiresAt`, the limits) and
 * empties a list (`scopes`, `allowedIpRanges`). The key itself never changes:
 * rotate it for a new secret.
 */
export class UpdateApiKeyDto {
  @ApiPropertyOptional({ example: 'ci-pipeline-key', nullable: true })
  @IsOptional()
  @IsString()
  name?: string | null;

  @ApiPropertyOptional({
    example: ['read:users', 'write:tokens'],
    nullable: true,
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  scopes?: string[] | null;

  @ApiPropertyOptional({
    example: '2027-01-01T00:00:00.000Z',
    nullable: true,
    description: 'null: the key never expires',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string | null;

  @ApiPropertyOptional({ example: 10000, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxRequestsPerDay?: number | null;

  @ApiPropertyOptional({ example: 100000, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxRequestsPerMonth?: number | null;

  @ApiPropertyOptional({ example: 100, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  rateLimitPerMinute?: number | null;

  @ApiPropertyOptional({
    description: 'Require client IP to be in allowedIpRanges',
  })
  @IsOptional()
  @IsBoolean()
  requireIpRestriction?: boolean;

  @ApiPropertyOptional({
    example: ['203.0.113.0/24', '198.51.100.7', '2001:db8::/32'],
    nullable: true,
    description:
      'Allowed IP ranges: IPv4 or IPv6 addresses or CIDR blocks. Replaces the whole list. An invalid entry is refused (400).',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @IsIpRange({ each: true })
  allowedIpRanges?: string[] | null;
}
