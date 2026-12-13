import {
  IsString,
  IsOptional,
  IsBoolean,
  Matches,
  MinLength,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const PRIMARY_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const PRIMARY_COLOR_MESSAGE =
  'primaryColor must be a hex colour in #rgb or #rrggbb format';

export class CreateOrganizationDto {
  @ApiProperty({ example: 'acme-corp' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/, {
    message: 'Slug must be a lowercase slug (e.g. "acme-corp")',
  })
  @MinLength(2)
  @MaxLength(64)
  slug!: string;

  @ApiProperty({ example: 'Acme Corporation' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name!: string;

  @ApiPropertyOptional({ example: 'Acme Corp' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  displayName?: string;

  @ApiPropertyOptional({ example: 'The worlds leading anvil supplier' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ example: 'https://cdn.example.com/logo.png' })
  @IsOptional()
  @IsString()
  logoUrl?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    pattern: PRIMARY_COLOR_PATTERN.source,
    example: '#FF5733',
  })
  @IsOptional()
  @Matches(PRIMARY_COLOR_PATTERN, { message: PRIMARY_COLOR_MESSAGE })
  primaryColor?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  requireMfa?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      "Home-realm discovery: a sign-in with an email address in one of the organization's verified domains goes to its SSO connection (the linked identity provider) instead of asking for a password.",
  })
  @IsOptional()
  @IsBoolean()
  ssoRedirectByEmailDomain?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      "Add users as members when their verified email address is in one of the organization's verified domains, or when they sign in through one of its SSO connections (with a verified address).",
  })
  @IsOptional()
  @IsBoolean()
  autoAssignMembers?: boolean;
}
