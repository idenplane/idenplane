import { IsString, IsOptional, MinLength } from 'class-validator';
import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { CreateRealmRoleDto } from './create-role.dto.js';

export class UpdateRoleDto {
  @ApiPropertyOptional({ example: 'admin' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @ApiPropertyOptional({ example: 'Administrator role' })
  @IsOptional()
  @IsString()
  description?: string;
}

export class UpdateRealmRoleDto extends PartialType(CreateRealmRoleDto, {
  skipNullProperties: false,
}) {}
