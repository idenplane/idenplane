import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsString,
  IsNotEmpty,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class CreateGroupDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsUUID()
  parentId?: string | null;

  @ApiPropertyOptional({
    default: false,
    description: 'Require MFA for members of this group and its subgroups.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsBoolean()
  requireMfa?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  path?: string;
}
