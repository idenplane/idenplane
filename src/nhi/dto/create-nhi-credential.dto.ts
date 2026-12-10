import {
  IsString,
  IsOptional,
  IsEnum,
  IsBoolean,
  IsArray,
  IsDateString,
  IsObject,
  IsInt,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NhiCredentialType, NhiTlsAuthMode } from '@prisma/client';
import { TlsClientAuthRuleFieldsDto } from './tls-client-auth-rules.dto.js';

export class CreateNhiCredentialDto extends TlsClientAuthRuleFieldsDto {
  @ApiProperty({ example: 'Production API Key' })
  @IsString()
  name!: string;

  @ApiPropertyOptional({ enum: NhiCredentialType, example: 'API_KEY' })
  @IsOptional()
  @IsEnum(NhiCredentialType)
  credentialType?: NhiCredentialType;

  @ApiPropertyOptional({
    enum: NhiTlsAuthMode,
    description:
      "RFC 8705 client authentication for the identity's OAuth client. SELF_SIGNED: certificatePem is the device's certificate, matched by its x5t#S256 (self_signed_tls_client_auth). PKI: exactly one tlsClientAuth* rule; any certificate the realm's trust anchors issue that matches it authenticates (tls_client_auth). Omitted: the credential never authenticates a client. Implies credentialType CERTIFICATE when that is omitted.",
  })
  @IsOptional()
  @IsEnum(NhiTlsAuthMode)
  tlsAuthMode?: NhiTlsAuthMode;

  @ApiPropertyOptional({
    description:
      'One PEM certificate. For CERTIFICATE and MTLS credentials it must be exactly one certificate and no private key.',
  })
  @IsOptional()
  @IsString()
  certificatePem?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  certificateChain?: string;

  @ApiPropertyOptional({
    description:
      'Refused for CERTIFICATE and MTLS credentials: the device keeps its private key.',
  })
  @IsOptional()
  @IsString()
  privateKeyPem?: string;

  @ApiPropertyOptional({
    enum: ['RS256', 'PS256', 'ES256', 'PS384', 'PS512'],
    description:
      'JWT credentials: the only `alg` the identity signs its assertions with. Default: RS256, ES256, PS256, PS384 or PS512.',
  })
  @IsOptional()
  @IsString()
  jwtSigningAlgorithm?: string;

  @ApiPropertyOptional({
    description:
      "JWT credentials: the `iss` the identity's assertions carry. Default: the identity's id (which is always their `sub`).",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  jwtIssuer?: string;

  @ApiPropertyOptional({
    description:
      "JWT credentials: the `aud` the identity's assertions must carry. Default: the realm's issuer or token endpoint URL.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  jwtAudience?: string;

  @ApiPropertyOptional({
    description:
      "JWT credentials: the `sub` the identity's assertions carry, for a workload identity issued elsewhere (a Kubernetes service account token: `system:serviceaccount:<namespace>:<name>`). Needs jwtIssuer; no other identity of the realm may expect the same jwtIssuer and jwtSubject. Default: the identity's id.",
    example: 'system:serviceaccount:payments:billing-bot',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  jwtSubject?: string;

  @ApiPropertyOptional({
    description:
      'JWT credentials: how far ahead, in seconds, the `exp` of an assertion may be (60 to 86400). Each `jti` is still accepted once, until the assertion expires. Default: 300 (five minutes).',
    minimum: 60,
    maximum: 86400,
    example: 3600,
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(86400)
  jwtMaxAssertionLifetime?: number;

  @ApiPropertyOptional({
    description:
      "JWT credentials: find the keys through OpenID Connect discovery of jwtIssuer (an https URL): its `/.well-known/openid-configuration` is fetched when the credential is created, and its `jwks_uri` stored as the credential's jwksUri. For a Kubernetes cluster whose service account issuer is published (EKS, GKE, AKS, or the API server's discovery endpoint). Instead of jwks, jwksUri and publicKeyPem.",
  })
  @IsOptional()
  @IsBoolean()
  jwksFromIssuer?: boolean;

  @ApiPropertyOptional({
    description:
      "JWT credentials: the public keys the identity's assertions are signed with, as a JWK Set (RSA of 2048 bits or more, or P-256). Give exactly one of jwks, jwksUri, publicKeyPem and jwksFromIssuer.",
    example: { keys: [{ kty: 'EC', crv: 'P-256', x: '…', y: '…' }] },
  })
  @IsOptional()
  @IsObject()
  jwks?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "JWT credentials: an https URL serving the identity's JWK Set, fetched when an assertion is checked and cached for five minutes.",
    example: 'https://workload.example.com/jwks.json',
  })
  @IsOptional()
  @IsString()
  jwksUri?: string;

  @ApiPropertyOptional({
    description:
      'JWT credentials: one PEM public key (SPKI), stored as a JWK Set. Never the private key.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16384)
  publicKeyPem?: string;

  @ApiPropertyOptional({ example: '2027-05-10T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  rotationRequired?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedIpRanges?: string[];
}
