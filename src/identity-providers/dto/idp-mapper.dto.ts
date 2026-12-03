import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  DEFAULT_IDP_MAPPER_SYNC_MODE,
  IDP_MAPPER_SYNC_MODES,
  IDP_MAPPER_TYPES,
  MAX_MAPPER_CLAIM_LENGTH,
  MAX_MAPPER_NAME_LENGTH,
} from '../idp-mappers.js';

export class CreateIdpMapperDto {
  @ApiProperty({ example: 'engineers-are-developers' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MAPPER_NAME_LENGTH)
  name!: string;

  @ApiProperty({
    enum: IDP_MAPPER_TYPES,
    description:
      'role: grant a realm role (or a client role, with targetClientId). group: add the user to a group. attribute: copy the claim into firstName, lastName or a custom attribute.',
  })
  @IsString()
  @IsIn([...IDP_MAPPER_TYPES])
  mapperType!: string;

  @ApiPropertyOptional({
    enum: IDP_MAPPER_SYNC_MODES,
    default: DEFAULT_IDP_MAPPER_SYNC_MODE,
    description:
      'FORCE: applied at every sign-in, and what the mapper gave is taken back when the claim no longer matches. IMPORT: applied at the first sign-in through the provider only.',
  })
  @IsOptional()
  @IsString()
  @IsIn([...IDP_MAPPER_SYNC_MODES])
  syncMode?: string;

  @ApiPropertyOptional({
    example: 'groups',
    description:
      'The claim (OIDC: ID token or userinfo; a dotted name such as realm_access.roles reads a nested claim) or the SAML attribute Name read. Required for attribute mappers; a role or group mapper without one applies at every sign-in.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MAPPER_CLAIM_LENGTH)
  claim?: string | null;

  @ApiPropertyOptional({
    example: 'engineering',
    description:
      'Role and group mappers: the value the claim must have, or contain when it is a list (exact, case-sensitive), or with claimValueRegex a pattern one of its values must match. Without one, any value matches. Attribute mappers: only with claimValueRegex.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MAPPER_CLAIM_LENGTH)
  claimValue?: string | null;

  @ApiPropertyOptional({
    default: false,
    description:
      'claimValue is a regular expression a claim value must match in full (Keycloak\'s "regex claim values"). Role and group mappers apply when a value matches; attribute mappers copy the first value that matches. Run by a linear-time engine, so no pattern can stall a sign-in: literals, ., classes, \\d \\w \\s, groups, | and the quantifiers * + ? {n,m}; no backreferences, lookarounds or flags. At most 256 characters; the first 100 values of a claim are tested, and values over 2048 characters never match.',
  })
  @IsOptional()
  @IsBoolean()
  claimValueRegex?: boolean;

  @ApiProperty({
    example: 'developer',
    description:
      'role: the role name. group: the group name. attribute: firstName, lastName or the name of a custom attribute of the realm.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MAPPER_NAME_LENGTH)
  target!: string;

  @ApiPropertyOptional({
    example: 'my-app',
    description:
      'Role mappers: the clientId of the client whose role `target` is. Without it, `target` is a realm role.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_MAPPER_NAME_LENGTH)
  targetClientId?: string | null;
}

export class UpdateIdpMapperDto extends PartialType(CreateIdpMapperDto) {}
