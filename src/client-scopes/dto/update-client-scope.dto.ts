import { IsString, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateClientScopeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description:
      'Only openid-connect or the unchanged legacy value is accepted.',
  })
  @IsOptional()
  @IsString()
  protocol?: string;
}
