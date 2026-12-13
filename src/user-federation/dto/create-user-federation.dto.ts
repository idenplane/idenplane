import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  Min,
  Max,
  IsIn,
  IsNotEmpty,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateUserFederationDto {
  @ApiProperty()
  @IsString()
  name!: string;

  @ApiPropertyOptional({ default: 'ldap' })
  @IsOptional()
  @IsString()
  providerType?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  priority?: number;

  @ApiProperty({ example: 'ldap://localhost:389' })
  @IsString()
  connectionUrl!: string;

  @ApiProperty({ example: 'cn=admin,dc=example,dc=com' })
  @IsString()
  bindDn!: string;

  @ApiProperty({
    description:
      'LDAP bind password. Stored encrypted and returned as "••••••"; sending that value back on update keeps the stored password.',
  })
  @IsString()
  bindCredential!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  startTls?: boolean;

  @ApiPropertyOptional({ default: 5000 })
  @IsOptional()
  @IsInt()
  @Min(1000)
  connectionTimeout?: number;

  @ApiProperty({ example: 'ou=users,dc=example,dc=com' })
  @IsString()
  usersDn!: string;

  @ApiPropertyOptional({ default: 'inetOrgPerson' })
  @IsOptional()
  @IsString()
  userObjectClass?: string;

  @ApiPropertyOptional({ default: 'uid' })
  @IsOptional()
  @IsString()
  usernameLdapAttr?: string;

  @ApiPropertyOptional({ default: 'uid' })
  @IsOptional()
  @IsString()
  rdnLdapAttr?: string;

  @ApiPropertyOptional({
    default: 'entryUUID',
    example: 'objectGUID',
    description:
      "The LDAP attribute holding each entry's stable id, stored on the linked user so a renamed DN or username keeps the same user: entryUUID (OpenLDAP and most servers), objectGUID (Active Directory; its binary value is read as the usual GUID string) or nsuniqueid (389 Directory Server, Red Hat Directory Server).",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  uuidLdapAttr?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  searchFilter?: string | null;

  @ApiPropertyOptional({
    default: 'on_demand',
    enum: ['on_demand', 'full', 'changed'],
    description:
      'on_demand: only when an admin triggers a sync. full: a full sync every syncPeriod seconds. changed: every syncPeriod seconds, a sync of the entries created or modified since the last successful sync (a full sync when there was none).',
  })
  @IsOptional()
  @IsString()
  @IsIn(['on_demand', 'full', 'changed'])
  syncMode?: string;

  @ApiPropertyOptional({ default: 3600, minimum: 60 })
  @IsOptional()
  @IsInt()
  @Min(60)
  syncPeriod?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  importEnabled?: boolean;

  @ApiPropertyOptional({
    default: 'READ_ONLY',
    enum: ['READ_ONLY', 'WRITABLE'],
    description:
      "READ_ONLY: Idenplane never writes to LDAP. WRITABLE: profile changes of linked users (the attributes their mappers map), password changes and resets are written to LDAP first, as the bind DN; when LDAP refuses, nothing changes locally. WRITABLE needs ldaps:// or startTls. Keycloak's UNSYNCED mode is not supported.",
  })
  @IsOptional()
  @IsString()
  @IsIn(['READ_ONLY', 'WRITABLE'], {
    message: 'editMode must be READ_ONLY or WRITABLE',
  })
  editMode?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Keycloak\'s "sync registrations", for a WRITABLE provider: a user created in the realm (admin API, self-registration, SCIM) first gets an entry under usersDn, with the mapped attributes and the password, and is linked to it; deleting a linked user deletes the entry, and a username change renames it (modify DN when the username is the RDN). Each is done in LDAP first; if LDAP refuses, nothing changes locally. With several such providers, the first by priority gets new users. Off: Idenplane never creates, deletes or renames entries.',
  })
  @IsOptional()
  @IsBoolean()
  syncRegistrations?: boolean;

  @ApiPropertyOptional({
    default: 'disable',
    enum: ['disable', 'ignore'],
    description:
      'What a full sync does with linked users that LDAP no longer returns: disable them (they are never deleted) or leave them as they are.',
  })
  @IsOptional()
  @IsString()
  @IsIn(['disable', 'ignore'])
  removeMissing?: string;

  @ApiPropertyOptional({
    default: 500,
    minimum: 1,
    maximum: 10000,
    description:
      'Page size of the LDAP paged results control (RFC 2696) used by searches.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  pageSize?: number;
}
