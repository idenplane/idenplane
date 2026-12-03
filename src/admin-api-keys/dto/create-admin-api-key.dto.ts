import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsIpRange } from '../../service-accounts/dto/is-ip-range.decorator.js';
import { ADMIN_PERMISSIONS } from '../../admin-rbac/admin-permissions.js';

export class CreateAdminApiKeyDto {
  @ApiProperty({ example: 'mcp-support-agent', maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({
    example: 'Read-only access for the support assistant',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({
    example: ['users:read', 'sessions:read'],
    description:
      'Admin permissions, `<resource>:read` or `<resource>:write` (`:write` includes `:read`).',
    enum: ADMIN_PERMISSIONS,
    isArray: true,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ADMIN_PERMISSIONS.length)
  @ArrayUnique()
  @IsIn(ADMIN_PERMISSIONS, { each: true })
  permissions!: string[];

  @ApiPropertyOptional({
    description:
      'Every realm, the master realm and server-wide routes included. Otherwise give `realms`.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  allRealms?: boolean;

  @ApiPropertyOptional({
    example: ['acme-demo'],
    description: 'Names of the realms the key is limited to (not master).',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(255, { each: true })
  realms?: string[];

  @ApiPropertyOptional({
    example: '2027-06-30T00:00:00.000Z',
    description: 'When the key stops working. None: it does not expire.',
  })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @ApiPropertyOptional({
    example: ['203.0.113.0/24', '2001:db8::/32'],
    description:
      'Client addresses or CIDR blocks the key may be used from. Empty: anywhere.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsIpRange({ each: true })
  allowedIps?: string[];
}
