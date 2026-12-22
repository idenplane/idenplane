/**
 * SCIM DTOs for request/response types
 */

import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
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

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  scopes?: string[];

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
      'inbound and bidirectional mappings apply when SCIM creates or updates a user. outbound is stored but not applied yet.',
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
