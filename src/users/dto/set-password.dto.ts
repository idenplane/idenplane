import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SetPasswordDto {
  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Require a new password at the next password sign-in',
  })
  @IsOptional()
  @IsBoolean()
  temporary?: boolean;
}
