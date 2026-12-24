import {
  IsString,
  IsOptional,
  IsEnum,
  IsBoolean,
  IsArray,
  IsObject,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { NhiIdentityType, NhiLifecycleStatus } from '@prisma/client';

export class UpdateNhiIdentityDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({ enum: NhiIdentityType })
  @IsOptional()
  @IsEnum(NhiIdentityType)
  identityType?: NhiIdentityType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    enum: NhiLifecycleStatus,
    description:
      'Uses the same transitions and audit trail as the lifecycle actions. ' +
      'Activate from PROVISIONING, suspend from ACTIVE, reactivate from SUSPENDED. ' +
      'Decommissioning is final and revokes all credentials.',
  })
  @IsOptional()
  @IsEnum(NhiLifecycleStatus)
  lifecycleStatus?: NhiLifecycleStatus;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  agentPurpose?: string | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissionScopes?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}
