import {
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { MAPPER_TYPES } from '../ldap-mappers.js';

export class CreateFederationMapperDto {
  @ApiProperty({ example: 'department' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @ApiProperty({
    enum: MAPPER_TYPES,
    description:
      'user-attribute-ldap-mapper: an LDAP attribute to a user field or custom attribute. group-ldap-mapper: LDAP groups to realm groups and memberships.',
  })
  @IsString()
  @IsIn([...MAPPER_TYPES])
  mapperType!: string;

  @ApiPropertyOptional({
    example: 'departmentNumber',
    description:
      'The LDAP attribute read. For a group mapper, the membership attribute: member (default), uniqueMember, memberUid, or memberOf.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ldapAttribute?: string;

  @ApiPropertyOptional({
    example: 'department',
    description:
      'Attribute mappers: email, firstName, lastName, or the name of a custom attribute of the realm. Not used by group mappers.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  userAttribute?: string;

  @ApiPropertyOptional({
    example: {
      groupsDn: 'ou=groups,dc=example,dc=com',
      groupObjectClass: 'groupOfNames',
      groupNameLdapAttr: 'cn',
      retrieveStrategy: 'member',
      membershipAttrType: 'DN',
      nestedGroups: false,
    },
    description:
      'Group mappers: groupsDn (required), groupObjectClass (groupOfNames), groupNameLdapAttr (cn), groupsFilter, retrieveStrategy (member | memberOf), membershipAttrType (DN | UID), nestedGroups (false; true makes a member of a group nested in another a member of both: LDAP_MATCHING_RULE_IN_CHAIN on Active Directory, otherwise the nesting among the groups under groupsDn, up to 20 levels, cycles ignored).',
  })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateFederationMapperDto extends PartialType(
  CreateFederationMapperDto,
) {}
