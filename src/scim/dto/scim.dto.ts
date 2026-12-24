/**
 * SCIM DTOs for request/response types
 */

import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SCIM_SCOPES, type ScimScope } from '../scim-access.js';
import {
  MAX_SCIM_MAPPING_PATH_LENGTH,
  SCIM_MAPPING_DIRECTIONS,
  SCIM_MAPPING_RESOURCE_TYPES,
} from '../scim-attribute-mappings.js';

export class CreateScimTokenDto {
  @ApiProperty({ example: 'Directory sync' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    enum: SCIM_SCOPES,
    isArray: true,
    minItems: 1,
    default: [...SCIM_SCOPES],
    description:
      'Choose at least one scope. Omitting scopes on creation stores all four for compatibility. Read permits GET and POST .search. Write permits creation, replacement, patching and deletion, including in Bulk. Without read access to that resource, write responses contain at most the core schema, id and meta. Stored scopes are enforced on older tokens too. A token created before 1.7 without a scope choice keeps full access to users and groups.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(SCIM_SCOPES, { each: true })
  scopes?: ScimScope[];

  @ApiPropertyOptional({ example: '2027-01-01T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class CreateScimAttributeMappingDto {
  @ApiProperty({
    enum: SCIM_MAPPING_RESOURCE_TYPES,
    example: 'User',
    description: 'The SCIM resource the mapping reads. Only User is mapped.',
  })
  @IsString()
  @IsIn([...SCIM_MAPPING_RESOURCE_TYPES])
  resourceType!: string;

  @ApiProperty({
    example:
      'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department',
    description:
      'The SCIM attribute path read, as in a PATCH path: `title`, `name.middleName`, `phoneNumbers[type eq "mobile"].value`, an enterprise extension attribute, or an attribute of another extension schema the client sends (`urn:…:User:costCode`). Not `password`, `id`, `meta` or `groups`.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SCIM_MAPPING_PATH_LENGTH)
  scimAttribute!: string;

  @ApiProperty({
    example: 'attributes.department',
    description:
      "What the value is written to when SCIM creates or updates a user: `firstName`, `lastName`, `email`, `locale` (one of the realm's languages), or `attributes.<name>` for the realm's custom attribute `<name>` (checked against its type).",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SCIM_MAPPING_PATH_LENGTH)
  idenplaneAttribute!: string;

  @ApiPropertyOptional({
    enum: SCIM_MAPPING_DIRECTIONS,
    default: 'inbound',
    description:
      'inbound maps SCIM attributes into Idenplane when SCIM creates or updates a user. bidirectional applies inbound only. outbound is stored but not used.',
  })
  @IsOptional()
  @IsString()
  @IsIn([...SCIM_MAPPING_DIRECTIONS])
  direction?: string;

  @ApiPropertyOptional({
    default: true,
    description: 'A disabled mapping is kept but not applied.',
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
