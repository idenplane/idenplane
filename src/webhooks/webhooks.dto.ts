import {
  IsString,
  IsOptional,
  IsBoolean,
  IsArray,
  IsUrl,
  MinLength,
  ArrayNotEmpty,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  type ValidationArguments,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsSafeWebhookUrl } from '../common/security/is-safe-webhook-url.validator.js';
import { eventTypePatternProblem } from './webhook-event-types.js';

/**
 * Every entry must be an event type name, a `prefix.*` wildcard that covers
 * at least one event type, or `*` (see eventTypePatternProblem).
 */
@ValidatorConstraint({ name: 'webhookEventTypes' })
class WebhookEventTypesConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      !Array.isArray(value) ||
      value.every(
        (t) => typeof t !== 'string' || eventTypePatternProblem(t) === null,
      )
    );
  }

  defaultMessage(args: ValidationArguments): string {
    const value: unknown = args.value;
    if (!Array.isArray(value)) return `${args.property} must be an array`;
    return value
      .map((t) => (typeof t === 'string' ? eventTypePatternProblem(t) : null))
      .filter((m): m is string => m !== null)
      .map((m) => `${args.property}: ${m}`)
      .join('; ');
  }
}

const EVENT_TYPES_HELP =
  'Event types to subscribe to. Each entry is an event type name ' +
  "('user.login'), a wildcard covering every type under a prefix " +
  "('user.*', 'nhi.*'), or '*' for every event. The list of event types is " +
  'served by GET /admin/realms/{realm}/webhooks/event-types.';

export class CreateWebhookDto {
  @ApiProperty({ example: 'https://example.com/webhook' })
  @IsUrl(
    { require_tld: false, require_protocol: true },
    { message: 'url must be a valid URL' },
  )
  @IsSafeWebhookUrl()
  url!: string;

  @ApiProperty({ example: 'my-signing-secret', minLength: 8 })
  @IsString()
  @MinLength(8)
  secret!: string;

  @ApiProperty({
    example: ['user.login', 'user.created', 'role.*'],
    description: EVENT_TYPES_HELP,
  })
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  @Validate(WebhookEventTypesConstraint)
  eventTypes!: string[];

  /**
   * Alias for `eventTypes` for API compatibility with clients that send `events`.
   * When `eventTypes` is not provided, `events` is used as a fallback.
   */
  @ApiPropertyOptional({
    example: ['user.login', 'user.created'],
    description: 'Alias for eventTypes. Used when eventTypes is not provided.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Validate(WebhookEventTypesConstraint)
  events?: string[];

  @ApiPropertyOptional({ example: 'My webhook for user events' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateWebhookDto {
  @ApiPropertyOptional({ example: 'https://example.com/webhook' })
  @IsOptional()
  @IsUrl(
    { require_tld: false, require_protocol: true },
    { message: 'url must be a valid URL' },
  )
  @IsSafeWebhookUrl()
  url?: string;

  @ApiPropertyOptional({ example: 'new-signing-secret', minLength: 8 })
  @IsOptional()
  @IsString()
  @MinLength(8)
  secret?: string;

  @ApiPropertyOptional({
    example: ['user.login', 'user.created', 'role.*'],
    description: EVENT_TYPES_HELP,
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  @Validate(WebhookEventTypesConstraint)
  eventTypes?: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Updated description',
  })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
