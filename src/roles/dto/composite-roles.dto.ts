import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Roles of one client, by name. */
export class ClientRoleNamesDto {
  @ApiProperty({
    example: 'billing-api',
    description: "The client's client_id (or its id)",
  })
  @IsString()
  clientId!: string;

  @ApiProperty({ example: ['invoice:read'] })
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  roles!: string[];
}

/**
 * The roles a composite role contains (or should stop containing): realm
 * roles by name, client roles by client and name. Both lists are optional;
 * adding needs at least one role in all.
 */
export class CompositeRolesDto {
  @ApiPropertyOptional({ example: ['viewer'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  realmRoles?: string[];

  @ApiPropertyOptional({
    type: [ClientRoleNamesDto],
    example: [{ clientId: 'billing-api', roles: ['invoice:read'] }],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ClientRoleNamesDto)
  clientRoles?: ClientRoleNamesDto[];
}
