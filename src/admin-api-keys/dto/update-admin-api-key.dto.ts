import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsIpRange } from '../../service-accounts/dto/is-ip-range.decorator.js';

/**
 * What an edit may change. Permissions and realms never change: create a
 * new key for other power.
 */
export class UpdateAdminApiKeyDto {
  @ApiPropertyOptional({ example: 'mcp-support-agent', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    example: 'Read-only access for the support assistant',
    maxLength: 500,
    nullable: true,
    description: 'Empty or null clears it.',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({
    example: ['203.0.113.0/24'],
    description:
      'Replaces the addresses or CIDR blocks the key may be used from (empty: anywhere). A scoped key can only set addresses it is itself limited to.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsIpRange({ each: true })
  allowedIps?: string[];

  @ApiPropertyOptional({
    example: '2027-03-31T00:00:00.000Z',
    description:
      'An earlier expiry (or a first one). An expiry is never moved later or removed: create a new key instead.',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
