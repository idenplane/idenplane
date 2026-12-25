import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  OmitType,
} from '@nestjs/swagger';
import { IsIn, IsObject, IsString, Matches, ValidateIf } from 'class-validator';
import { PROTOCOL_MAPPER_TYPES } from '../../scopes/protocol-mapper.executor.js';

export class CreateProtocolMapperDto {
  @ApiProperty({ example: 'Realm role names' })
  @IsString()
  @Matches(/\S/, { message: 'name must not be blank' })
  name!: string;

  @ApiPropertyOptional({
    enum: PROTOCOL_MAPPER_TYPES,
    example: 'oidc-role-list-mapper',
    description:
      'Required on create unless protocolMapper is supplied. The type cannot change on update.',
  })
  @ValidateIf(
    (dto: CreateProtocolMapperDto) =>
      dto.mapperType !== undefined || dto.protocolMapper === undefined,
  )
  @IsIn(PROTOCOL_MAPPER_TYPES)
  mapperType?: string;

  @ApiPropertyOptional({
    enum: PROTOCOL_MAPPER_TYPES,
    description: 'Keycloak alias for mapperType.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(PROTOCOL_MAPPER_TYPES)
  protocolMapper?: string;

  @ApiPropertyOptional({
    default: 'openid-connect',
    enum: ['openid-connect'],
    description: 'The protocol cannot change on update.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(['openid-connect'])
  protocol?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Use claim.name with user.attribute (username, email, emailVerified, firstName or lastName) for a user field or with claim.value for a fixed value. ' +
      'The role list defaults to nested realm_access. The Keycloak realm role mapper requires claim.name for its flat array. ' +
      'Groups accept claim.name, full.path and introspection.token.claim. Organizations accept claim.name, addOrganizationId and addOrganizationAttributes. ' +
      'Audiences require included.client.audience or included.custom.audience. Full name and acr/amr need no keys. Only userinfo.token.claim applies to acr/amr. ' +
      'The access.token.claim, id.token.claim and userinfo.token.claim switches accept booleans or the strings "true" and "false". A PUT replaces the config but preserves omitted switches.',
    example: {
      'claim.name': 'role_names',
      'access.token.claim': 'true',
      'id.token.claim': 'false',
      'userinfo.token.claim': 'true',
    },
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateProtocolMapperDto extends PartialType(
  OmitType(CreateProtocolMapperDto, ['protocol'] as const),
  { skipNullProperties: false },
) {
  @ApiPropertyOptional({
    description:
      'The protocol cannot change on update. An unchanged legacy value is accepted.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(/\S/)
  protocol?: string;
}
