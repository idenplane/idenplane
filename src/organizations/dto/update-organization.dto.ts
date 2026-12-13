import {
  IsString,
  IsOptional,
  IsBoolean,
  MaxLength,
  Matches,
  MinLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  PRIMARY_COLOR_MESSAGE,
  PRIMARY_COLOR_PATTERN,
} from './create-organization.dto.js';

export class UpdateOrganizationDto {
  @ApiPropertyOptional({ example: 'Acme Corporation' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'Acme Corp' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  displayName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  logoUrl?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    pattern: PRIMARY_COLOR_PATTERN.source,
  })
  @IsOptional()
  @Matches(PRIMARY_COLOR_PATTERN, { message: PRIMARY_COLOR_MESSAGE })
  primaryColor?: string | null;

  @ApiPropertyOptional()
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
