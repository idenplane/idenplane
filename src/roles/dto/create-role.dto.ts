import {
  IsBoolean,
  IsString,
  IsOptional,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateRoleDto {
  @ApiProperty({ example: 'admin' })
  @IsString()
  @MinLength(2)
  name!: string;

  @ApiPropertyOptional({ example: 'Administrator role' })
  @IsOptional()
  @IsString()
  description?: string;
}

export class CreateRealmRoleDto extends CreateRoleDto {
  @ApiPropertyOptional({
    default: false,
    description:
      'Require MFA for everyone who holds this realm role, including through groups and composites.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsBoolean()
  requireMfa?: boolean;
}
