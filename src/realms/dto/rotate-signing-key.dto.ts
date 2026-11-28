import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class RotateSigningKeyDto {
  @ApiPropertyOptional({
    description:
      'Also retire every other key of the realm at once: every token, ID token and SAML signature made with them stops verifying, so everyone signs in again. For a key that leaked. Without it, the previous key stays published and keeps verifying what it signed until it is retired.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  retirePrevious?: boolean;
}
