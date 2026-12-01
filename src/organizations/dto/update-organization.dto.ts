import {
  IsString,
  IsOptional,
  IsBoolean,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateOrganizationDto {
  @ApiPropertyOptional({ example: 'Acme Corporation' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  name?: string;

  @ApiPropertyOptional({ example: 'Acme Corp' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  displayName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  logoUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  primaryColor?: string;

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
