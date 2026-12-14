import {
  IsIn,
  IsString,
  IsOptional,
  IsBoolean,
  IsEmail,
  MinLength,
  Matches,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { SUPPORTED_LOCALES } from '../../theme/i18n.service.js';

const NO_HTML = /^[^<>]*$/;
const NO_HTML_MSG = 'must not contain HTML tags or angle brackets';

export class CreateUserDto {
  @ApiProperty({ example: 'johndoe' })
  @IsString()
  @MinLength(2)
  @Matches(NO_HTML, { message: `username ${NO_HTML_MSG}` })
  username!: string;

  @ApiPropertyOptional({
    example: 'john@example.com',
    type: String,
    nullable: true,
  })
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  @IsOptional()
  @IsEmail()
  email?: string | null;

  @ApiPropertyOptional({ example: 'John', type: String, nullable: true })
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  @IsOptional()
  @IsString()
  @Matches(NO_HTML, { message: `firstName ${NO_HTML_MSG}` })
  firstName?: string | null;

  @ApiPropertyOptional({ example: 'Doe', type: String, nullable: true })
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  @IsOptional()
  @IsString()
  @Matches(NO_HTML, { message: `lastName ${NO_HTML_MSG}` })
  lastName?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  emailVerified?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(8)
  password?: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Require a new password at the next password sign-in',
  })
  @IsOptional()
  @IsBoolean()
  temporary?: boolean;

  @ApiPropertyOptional({
    example: 'ar',
    enum: [...SUPPORTED_LOCALES, ''],
    description:
      "The user's language (pages and emails): one of the realm's languages (its supportedLocales, or every bundled language when it lists none). An empty string clears it, so the realm's default applies.",
  })
  @IsOptional()
  @IsIn([...SUPPORTED_LOCALES, ''])
  locale?: string;
}
