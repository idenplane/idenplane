import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import {
  SIGNING_ALGORITHMS,
  type SigningAlgorithm,
} from '../../crypto/signing-algorithms.js';

export class RotateSigningKeyDto {
  @ApiPropertyOptional({
    description:
      'Also retire every other key of the realm with the same algorithm at once: every token, ID token and SAML signature made with them stops verifying, so everyone signs in again. For a key that leaked. Without it, the previous key stays published and keeps verifying what it signed until it is retired. Keys of other algorithms are left alone.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  retirePrevious?: boolean;

  @ApiPropertyOptional({
    description:
      'The algorithm of the new key: RS256 and PS256/PS384/PS512 (RSA 2048), ES256 (EC P-256), or EdDSA (Ed25519, RFC 8037). Each algorithm has its own current key; rotating an algorithm the realm has no key of yet adds its first key. SAML always signs with the RS256 key.',
    enum: SIGNING_ALGORITHMS,
    default: 'RS256',
  })
  @IsOptional()
  @IsIn(SIGNING_ALGORITHMS)
  algorithm?: SigningAlgorithm;
}
