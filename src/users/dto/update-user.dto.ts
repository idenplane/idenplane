import {
  IsIn,
  IsString,
  IsOptional,
  IsBoolean,
  IsEmail,
  Matches,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { SUPPORTED_LOCALES } from '../../theme/i18n.service.js';

const NO_HTML = /^[^<>]*$/;
const NO_HTML_MSG = 'must not contain HTML tags or angle brackets';

export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'john@example.com' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: 'John' })
  @IsOptional()
  @IsString()
  @Matches(NO_HTML, { message: `firstName ${NO_HTML_MSG}` })
  firstName?: string;

  @ApiPropertyOptional({ example: 'Doe' })
  @IsOptional()
  @IsString()
  @Matches(NO_HTML, { message: `lastName ${NO_HTML_MSG}` })
  lastName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  emailVerified?: boolean;

  @ApiPropertyOptional({
    example: 'ar',
    enum: [...SUPPORTED_LOCALES, ''],
    description:
      "The user's language (pages and emails): one of the realm's languages (its supportedLocales, or every bundled language when it lists none). Sending back a saved value the realm no longer offers keeps it. An empty string clears it, so the realm's default applies.",
  })
  @IsOptional()
  @IsIn([...SUPPORTED_LOCALES, ''])
  locale?: string;
}
