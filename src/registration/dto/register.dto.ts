import {
  IsString,
  IsOptional,
  IsBoolean,
  IsEmail,
  MinLength,
  Matches,
  IsObject,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegisterDto {
  @ApiProperty({
    example: 'johndoe',
    description: 'Username for the new account',
  })
  @IsString()
  @MinLength(3)
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message:
      'Username may only contain letters, digits, underscores, and hyphens',
  })
  username!: string;

  @ApiProperty({
    example: 'john@example.com',
    description: 'Email address for the new account',
  })
  @IsEmail()
  email!: string;

  @ApiProperty({
    example: 'SecurePassword123!',
    description: 'Password for the new account',
  })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiPropertyOptional({ example: 'John' })
  @IsOptional()
  @IsString()
  firstName?: string;

  @ApiPropertyOptional({ example: 'Doe' })
  @IsOptional()
  @IsString()
  lastName?: string;

  @ApiPropertyOptional({
    description:
      "CAPTCHA response token from the realm's provider. Required when the realm has CAPTCHA enabled (reCAPTCHA v3 tokens must be generated with action `register`).",
  })
  @IsOptional()
  @IsString()
  captchaToken?: string;

  @ApiPropertyOptional({
    description: 'Required when the realm has a usable terms of service link.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  acceptTerms?: boolean;

  @ApiPropertyOptional({
    description:
      'Values by name from GET /realms/{realmName}/registration/fields. Supply required fields unless a valid default applies. Invalid stored defaults and attributes outside the registration fields are ignored.',
  })
  @IsOptional()
  @IsObject()
  attributes?: Record<string, string>;
}

export class VerifyEmailDto {
  @ApiProperty({ description: 'Email verification token' })
  @IsString()
  token!: string;
}

export class ResendVerificationDto {
  @ApiProperty({ example: 'john@example.com' })
  @IsEmail()
  email!: string;
}

export class ApproveRegistrationDto {
  @ApiPropertyOptional({ description: 'Optional note for the approval' })
  @IsOptional()
  @IsString()
  note?: string;
}

export class RejectRegistrationDto {
  @ApiPropertyOptional({ description: 'Reason for rejecting the registration' })
  @IsOptional()
  @IsString()
  reason?: string;
}
