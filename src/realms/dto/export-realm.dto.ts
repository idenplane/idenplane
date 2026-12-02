import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  MAX_PASSPHRASE_LENGTH,
  MIN_PASSPHRASE_LENGTH,
} from '../export/credentials-envelope.js';

/** `POST /admin/realms/{realm}/export`: the GET export's options, plus credentials. */
export class ExportRealmDto {
  @ApiPropertyOptional({ description: 'Include users', default: false })
  @IsOptional()
  @IsBoolean()
  includeUsers?: boolean;

  @ApiPropertyOptional({
    description:
      'Include secrets (client secret hashes, decrypted provider credentials), as with GET',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  includeSecrets?: boolean;

  @ApiPropertyOptional({
    description:
      "Include the users' password hashes and verified authenticator (TOTP) seeds, encrypted with a key derived from `passphrase` (scrypt, AES-256-GCM). Implies includeUsers. Super-admin only, recorded in the admin event trail.",
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  includeCredentials?: boolean;

  @ApiPropertyOptional({
    description: `With includeCredentials: the passphrase the credentials are encrypted with (${MIN_PASSPHRASE_LENGTH} to ${MAX_PASSPHRASE_LENGTH} characters). Never stored or logged; the import needs the same one.`,
    minLength: MIN_PASSPHRASE_LENGTH,
    maxLength: MAX_PASSPHRASE_LENGTH,
    format: 'password',
  })
  @ValidateIf((o: ExportRealmDto) => o.includeCredentials === true)
  @IsString()
  @MinLength(MIN_PASSPHRASE_LENGTH)
  @MaxLength(MAX_PASSPHRASE_LENGTH)
  passphrase?: string;
}
