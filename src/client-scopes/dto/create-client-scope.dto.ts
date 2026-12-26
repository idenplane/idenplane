import { IsIn, IsString, IsOptional, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CLIENT_SCOPE_NAME_PATTERN,
  CLIENT_SCOPE_NAME_RULE,
} from '../../scopes/scope-names.js';

export class CreateClientScopeDto {
  @ApiProperty({
    example: 'orders:read',
    description:
      'Letters, digits and `: . _ - / *` only, 1 to 255 characters. Discovery lists it in `scopes_supported`.',
    pattern: CLIENT_SCOPE_NAME_PATTERN.source,
    maxLength: 255,
  })
  @IsString()
  // A fixed message: the rejected value is never echoed back.
  @Matches(CLIENT_SCOPE_NAME_PATTERN, {
    message: `name ${CLIENT_SCOPE_NAME_RULE}`,
  })
  name!: string;

  @ApiPropertyOptional({ example: 'My custom scope' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ default: 'openid-connect', enum: ['openid-connect'] })
  @IsOptional()
  @IsIn(['openid-connect'])
  protocol?: string;
}
