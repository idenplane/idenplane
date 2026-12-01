import {
  IsString,
  IsBoolean,
  IsOptional,
  IsObject,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateSsoConnectionDto {
  @ApiPropertyOptional({ example: 'Corporate OIDC' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: 'Provider-specific configuration object',
  })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({
    example: 'acme-okta',
    nullable: true,
    description:
      'Alias of the realm identity provider this connection signs users in through; null unlinks it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  identityProviderAlias?: string | null;
}
