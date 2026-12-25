import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import { IsObject } from 'class-validator';

export const MAX_PLUGIN_CONFIG_BYTES = 16 * 1024;

export class PluginConfigDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: `Non-secret settings. Replacements may contain at most ${MAX_PLUGIN_CONFIG_BYTES} UTF-8 bytes of compact JSON. An empty object clears the settings.`,
    example: { logLevel: 'info' },
  })
  @IsObject()
  config!: Prisma.InputJsonObject;
}

export class PluginSummaryDto {
  @ApiProperty({ example: 'example-event-logger' })
  name!: string;

  @ApiProperty({ example: '1.0.0' })
  version!: string;

  @ApiPropertyOptional({ example: 'Logs all auth events to the console' })
  description?: string;

  @ApiProperty({
    example: 'event-listener',
    enum: ['auth-provider', 'event-listener', 'token-enrichment', 'theme'],
  })
  type!: string;

  @ApiProperty({ example: true })
  enabled!: boolean;

  @ApiPropertyOptional({ example: { logLevel: 'info' } })
  config!: Record<string, any> | null;

  @ApiProperty()
  installedAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}
