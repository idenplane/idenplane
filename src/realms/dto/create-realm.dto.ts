import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  IsNumber,
  IsArray,
  IsEnum,
  IsIn,
  IsObject,
  Min,
  Max,
  MinLength,
  Matches,
  NotContains,
  ValidateIf,
  ValidateNested,
  ArrayMaxSize,
  registerDecorator,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  EmailProviderType,
  EmailProviderConfigDto,
} from '../../email/dto/email-config.dto.js';
import { IsEmailSender } from '../../email/email-sender.js';
import { SmsProviderType } from '../../sms/dto/sms-config.dto.js';
import { RealmSmsProviderConfigDto } from './sms-config.dto.js';
import { CAPTCHA_PROVIDERS } from '../../captcha/captcha-config.js';
import {
  SIGNING_ALGORITHMS,
  type SigningAlgorithm,
} from '../../crypto/signing-algorithms.js';
import {
  PAR_DEFAULT_LIFESPAN,
  PAR_MAX_LIFESPAN,
  PAR_MIN_LIFESPAN,
} from '../../oauth/par.service.js';
import {
  MAX_PRE_PUBLISH_HOURS,
  MAX_RETAIN_DAYS,
  MAX_ROTATION_DAYS,
} from '../signing-key-schedule.js';
import {
  DEFAULT_REGISTRATION_AUTH_METHODS,
  DEFAULT_REGISTRATION_GRANT_TYPES,
  MAX_POLICY_ENTRIES,
  REGISTRATION_AUTH_METHODS,
  REGISTRATION_GRANT_TYPES,
  isValidRedirectHostPattern,
} from '../../client-registration/client-registration-policy.js';
import { CLIENT_SCOPE_NAME_PATTERN } from '../../scopes/scope-names.js';
import {
  PLACEHOLDER_TYPED_OVER,
  SECRET_PLACEHOLDER,
} from '../secret-placeholder.js';

/** Every entry a valid redirect host pattern (isValidRedirectHostPattern). */
function IsRedirectHostPatterns(): PropertyDecorator {
  return (object: object, propertyName: string | symbol) =>
    registerDecorator({
      name: 'isRedirectHostPatterns',
      target: object.constructor,
      propertyName: String(propertyName),
      options: {
        message: `${String(propertyName)} must be host names, IP addresses or *.domain patterns`,
      },
      validator: {
        validate: (value: unknown) =>
          Array.isArray(value) && value.every(isValidRedirectHostPattern),
      },
    });
}

export class CreateRealmDto {
  @ApiProperty({ example: 'my-app' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/, {
    message: 'Realm name must be a lowercase slug (e.g. "my-app")',
  })
  name!: string;

  @ApiPropertyOptional({ example: 'My Application' })
  @IsOptional()
  @IsString()
  displayName?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ default: 300 })
  @IsOptional()
  @IsInt()
  @Min(60)
  accessTokenLifespan?: number;

  @ApiPropertyOptional({ default: 1800 })
  @IsOptional()
  @IsInt()
  @Min(60)
  refreshTokenLifespan?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  smtpHost?: string;

  @ApiPropertyOptional({ default: 587 })
  @IsOptional()
  @IsInt()
  smtpPort?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  smtpUser?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  smtpPassword?: string;

  @ApiPropertyOptional({
    description:
      "Sender of the realm's SMTP email: one address, with or without a name",
    example: 'Acme <noreply@example.com>',
  })
  @IsOptional()
  @IsString()
  @IsEmailSender()
  smtpFrom?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  smtpSecure?: boolean;

  @ApiPropertyOptional({
    description: 'Email provider to use',
    enum: EmailProviderType,
    default: EmailProviderType.SMTP,
  })
  @IsOptional()
  @IsEnum(EmailProviderType)
  emailProvider?: EmailProviderType;

  @ApiPropertyOptional({
    description: 'Provider-specific email configuration',
    type: EmailProviderConfigDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => EmailProviderConfigDto)
  emailProviderConfig?: EmailProviderConfigDto;

  // Password policies
  @ApiPropertyOptional({ default: 8 })
  @IsOptional()
  @IsInt()
  @Min(1)
  passwordMinLength?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  passwordRequireUppercase?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  passwordRequireLowercase?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  passwordRequireDigits?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  passwordRequireSpecialChars?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  passwordHistoryCount?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  passwordMaxAgeDays?: number;

  @ApiPropertyOptional({
    default: false,
    description:
      'Refuse a new password that appears in the Have I Been Pwned "Pwned Passwords" breach corpus. Only the first 5 hex characters of the password\'s SHA-1 hash are sent (k-anonymity). When the service cannot be reached the password is accepted (fail-open) and a warning is logged.',
  })
  @IsOptional()
  @IsBoolean()
  passwordBreachCheck?: boolean;

  @ApiPropertyOptional({
    default: 1,
    description:
      'With passwordBreachCheck: how many times a password must appear in the breach corpus to be refused. 1 refuses every breached password.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  passwordBreachMinCount?: number;

  // Brute force. Defaults: src/realms/realm-security-defaults.ts.
  @ApiPropertyOptional({
    default: true,
    description:
      'Temporary account lockout after repeated failed sign-ins. On for new realms.',
  })
  @IsOptional()
  @IsBoolean()
  bruteForceEnabled?: boolean;

  @ApiPropertyOptional({ default: 10 })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxLoginFailures?: number;

  @ApiPropertyOptional({ default: 300, description: 'Seconds' })
  @IsOptional()
  @IsInt()
  @Min(1)
  lockoutDuration?: number;

  @ApiPropertyOptional({ default: 900, description: 'Seconds' })
  @IsOptional()
  @IsInt()
  @Min(1)
  failureResetTime?: number;

  @ApiPropertyOptional({
    default: 0,
    description:
      'Lockouts before the account is disabled for good. 0 = never. Anyone who knows a username can trigger it, so leave it at 0 unless you accept that.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  permanentLockoutAfter?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      'Per-IP lockout (with bruteForceEnabled): ipLockoutMaxFailures failed sign-ins from one client IP within ipLockoutWindow, for any usernames, block sign-in from that IP for ipLockoutDuration. No account is locked. On for new realms; realms created before 0.17.0 have it off.',
  })
  @IsOptional()
  @IsBoolean()
  ipLockoutEnabled?: boolean;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  ipLockoutMaxFailures?: number;

  // At most 12 hours each: failures are kept for 24 hours
  // (BruteForceService.cleanupOldFailures), and a lock is read from the
  // failures of the window before it.
  @ApiPropertyOptional({ default: 900, description: 'Seconds, at most 43200' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(43200)
  ipLockoutWindow?: number;

  @ApiPropertyOptional({ default: 900, description: 'Seconds, at most 43200' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(43200)
  ipLockoutDuration?: number;

  // Registration
  @ApiPropertyOptional({
    default: true,
    description: 'Allow self-service user registration',
  })
  @IsOptional()
  @IsBoolean()
  registrationAllowed?: boolean;

  // Email verification
  @ApiPropertyOptional({
    default: false,
    description: 'Require email verification before login',
  })
  @IsOptional()
  @IsBoolean()
  requireEmailVerification?: boolean;

  // Magic link / passwordless authentication
  @ApiPropertyOptional({
    default: false,
    description: 'Enable magic link / passwordless email authentication',
  })
  @IsOptional()
  @IsBoolean()
  magicLinkEnabled?: boolean;

  @ApiPropertyOptional({
    default: 600,
    description: 'Magic link expiry in seconds (default 10 minutes)',
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  magicLinkExpirySeconds?: number;

  @ApiPropertyOptional({
    default: 3,
    description: 'Max magic link requests per email per rate limit window',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  magicLinkRateLimitPerEmail?: number;

  @ApiPropertyOptional({
    default: 900,
    description: 'Magic link rate limit window in seconds (default 15 minutes)',
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  magicLinkRateLimitWindowSeconds?: number;

  @ApiPropertyOptional({
    description:
      "Subject of the sign-in link email, in every language. Leave empty (the default) to use the email theme's localized `magicLinkSubject`.",
  })
  @IsOptional()
  @IsString()
  magicLinkEmailSubject?: string;

  @ApiPropertyOptional({
    description:
      "Handlebars body of the sign-in link email, replacing the email theme's `magic-link` template. It gets `{{magicLinkUrl}}` (also as `{{link}}`), `{{email}}`, `{{realmName}}`, `{{realmDisplayName}}`, `{{locale}}` and the `msg` helper. Leave empty (the default) to use the theme template, which is localized.",
  })
  @IsOptional()
  @IsString()
  magicLinkEmailTemplate?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Offer "Email me a code" on the hosted sign-in page: a one-time code sent to the account\'s verified address signs the user in (MFA and the other sign-in rules still apply). "Email me a sign-in link" is offered when `magicLinkEnabled` is on.',
  })
  @IsOptional()
  @IsBoolean()
  emailOtpLoginEnabled?: boolean;

  @ApiPropertyOptional({
    default: true,
    description:
      'The organization admin portal in the account console: owners and admins of an organization manage its members, invitations, domains, SSO connection and MFA requirement themselves, signed in as themselves (no admin API key). On for new realms; realms created before 0.24.0 have it off.',
  })
  @IsOptional()
  @IsBoolean()
  orgAdminPortalEnabled?: boolean;

  @ApiPropertyOptional({
    default: 15,
    minimum: 0,
    maximum: 1440,
    description:
      'In the organization admin portal, changing the SSO connection or the MFA requirement of an organization needs a sign-in within this many minutes; an older sign-in signs in again first. 0: no recent sign-in needed. 15 for new realms; realms created before 0.25.0 have 0.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  orgAdminReauthMinutes?: number;

  // MFA
  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  mfaRequired?: boolean;

  // Offline tokens
  @ApiPropertyOptional({ default: 2592000 })
  @IsOptional()
  @IsInt()
  @Min(60)
  offlineTokenLifespan?: number;

  // Events configuration
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  eventsEnabled?: boolean;

  @ApiPropertyOptional({ default: 604800 })
  @IsOptional()
  @IsInt()
  @Min(60)
  eventsExpiration?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  adminEventsEnabled?: boolean;

  // Rate limiting
  @ApiPropertyOptional({
    default: false,
    description: 'Enable per-client/user/IP rate limiting',
  })
  @IsOptional()
  @IsBoolean()
  rateLimitEnabled?: boolean;

  @ApiPropertyOptional({
    default: 60,
    description: 'Max token requests per minute per OAuth client',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  clientRateLimitPerMinute?: number;

  @ApiPropertyOptional({
    default: 1000,
    description: 'Max token requests per hour per OAuth client',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  clientRateLimitPerHour?: number;

  @ApiPropertyOptional({
    default: 30,
    description: 'Max admin API requests per minute per user',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  userRateLimitPerMinute?: number;

  @ApiPropertyOptional({
    default: 500,
    description: 'Max admin API requests per hour per user',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  userRateLimitPerHour?: number;

  @ApiPropertyOptional({
    default: 20,
    description: 'Max login requests per minute per IP address',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  ipRateLimitPerMinute?: number;

  @ApiPropertyOptional({
    default: 200,
    description: 'Max login requests per hour per IP address',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  ipRateLimitPerHour?: number;

  // Session management
  @ApiPropertyOptional({
    default: 10,
    description:
      'Maximum number of concurrent active sessions per user (oldest session is evicted when the limit is reached, 0 = unlimited)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  maxSessionsPerUser?: number;

  @ApiPropertyOptional({
    default: 0,
    description:
      'SSO session idle timeout in seconds (Keycloak ssoSessionIdleTimeout). A browser SSO session not used for this long ends, and a normal (not offline) refresh token not used for this long expires. 0 = off (the default): sessions end only at their maximum lifetime (refreshTokenLifespan). Otherwise at least 60. Set it longer than accessTokenLifespan, or clients that refresh only when their access token expires are signed out between refreshes.',
  })
  @IsOptional()
  // 0 (off) needs no further check; any other value must be at least 60.
  @ValidateIf((_, value) => value !== 0)
  @IsInt()
  @Min(60, { message: 'ssoSessionIdleTimeout must be 0 (off) or at least 60' })
  ssoSessionIdleTimeout?: number;

  @ApiPropertyOptional({
    default: 2592000,
    description:
      'How long a "remember me" SSO session lives, in seconds (Keycloak ssoSessionMaxLifespanRememberMe). When the user ticks "remember me", the browser SSO session and its cookie last this long from sign-in, and never less than refreshTokenLifespan. 0 turns remember-me off: the session lasts as without it and the cookie ends with the browser session. Default 2592000 (30 days), at most 31536000. OAuth sessions and refresh tokens are not affected.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(31536000)
  ssoSessionMaxLifespanRememberMe?: number;

  @ApiPropertyOptional({
    default: 0,
    description:
      'Idle timeout of a "remember me" SSO session, in seconds (Keycloak ssoSessionIdleTimeoutRememberMe). A remembered browser SSO session not used for this long ends. 0 (the default) means ssoSessionIdleTimeout applies to remembered sessions too. Otherwise at least 60 and at most 31536000. Refresh tokens are not affected.',
  })
  @IsOptional()
  // 0 (use ssoSessionIdleTimeout) needs no further check.
  @ValidateIf((_, value) => value !== 0)
  @IsInt()
  @Min(60, {
    message:
      'ssoSessionIdleTimeoutRememberMe must be 0 (use ssoSessionIdleTimeout) or at least 60',
  })
  @Max(31536000)
  ssoSessionIdleTimeoutRememberMe?: number;

  // Theming
  @ApiPropertyOptional({
    default: 'idenplane',
    description: 'Name of the theme preset to use',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  themeName?: string;

  @ApiPropertyOptional({
    description: 'Realm theme configuration (color overrides)',
  })
  @IsOptional()
  @IsObject()
  theme?: Record<string, unknown>;

  @ApiPropertyOptional({
    default: 'idenplane',
    description: 'Login page theme',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  loginTheme?: string;

  @ApiPropertyOptional({
    default: 'idenplane',
    description: 'Account page theme',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  accountTheme?: string;

  @ApiPropertyOptional({
    default: 'idenplane',
    description: 'Email template theme',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  emailTheme?: string;

  // Impersonation
  @ApiPropertyOptional({
    default: false,
    description: 'Allow admin impersonation of users',
  })
  @IsOptional()
  @IsBoolean()
  impersonationEnabled?: boolean;

  @ApiPropertyOptional({
    default: 3600,
    description: 'Max duration (seconds) of an impersonation session',
  })
  @IsOptional()
  @IsInt()
  impersonationMaxDuration?: number;

  // WebAuthn / passkeys
  @ApiPropertyOptional({
    default: false,
    description: 'Enable WebAuthn / passkey authentication',
  })
  @IsOptional()
  @IsBoolean()
  webAuthnEnabled?: boolean;

  @ApiPropertyOptional({ description: 'WebAuthn Relying Party display name' })
  @IsOptional()
  @IsString()
  webAuthnRpName?: string;

  @ApiPropertyOptional({
    description: 'WebAuthn Relying Party ID (origin domain)',
  })
  @IsOptional()
  @IsString()
  webAuthnRpId?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Require WebAuthn user verification (biometric or PIN) on registration and login',
  })
  @IsOptional()
  @IsBoolean()
  webAuthnUserVerificationRequired?: boolean;

  @ApiPropertyOptional({
    default: true,
    description:
      "Count a user's passkeys and security keys as a second factor after the password: a user who registered one is asked for it (or for another second factor), and it satisfies required MFA. Needs webAuthnEnabled. true for new realms; realms created before 0.27.0 have false.",
  })
  @IsOptional()
  @IsBoolean()
  webAuthnMfaEnabled?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'Offer one-time codes sent to the verified email address as a second factor. Weaker than an authenticator app or a security key. Needs email delivery for the realm. Turning it off stops new enrolments; users who turned it on keep it.',
  })
  @IsOptional()
  @IsBoolean()
  emailMfaEnabled?: boolean;

  // SMS provider + OTP (the admin UI's SMS tab)
  @ApiPropertyOptional({
    default: false,
    description:
      'Offer SMS one-time codes as an MFA method. Not yet enforced at login.',
  })
  @IsOptional()
  @IsBoolean()
  smsMfaEnabled?: boolean;

  @ApiPropertyOptional({ enum: SmsProviderType, default: SmsProviderType.NONE })
  @IsOptional()
  @IsEnum(SmsProviderType)
  smsProvider?: SmsProviderType;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "Sender ID or phone number. Falls back to the provider's env variable.",
  })
  @IsOptional()
  @IsString()
  smsFrom?: string | null;

  @ApiPropertyOptional({ type: () => RealmSmsProviderConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RealmSmsProviderConfigDto)
  smsProviderConfig?: RealmSmsProviderConfigDto;

  @ApiPropertyOptional({ description: 'OTP code length (digits)', default: 6 })
  @IsOptional()
  @IsInt()
  @Min(4)
  @Max(8)
  otpLength?: number;

  @ApiPropertyOptional({
    description: 'OTP code lifetime in seconds',
    default: 300,
  })
  @IsOptional()
  @IsInt()
  @Min(30)
  @Max(600)
  otpExpirySeconds?: number;

  @ApiPropertyOptional({
    description: 'Maximum SMS codes a user can request per rate-limit window',
    default: 3,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  smsMaxRequestsPerUser?: number;

  @ApiPropertyOptional({
    description: 'SMS rate-limit window in seconds',
    default: 900,
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(3600)
  smsRateLimitWindow?: number;

  // Adaptive authentication
  @ApiPropertyOptional({
    default: false,
    description: 'Enable AI-powered adaptive / risk-based authentication',
  })
  @IsOptional()
  @IsBoolean()
  adaptiveAuthEnabled?: boolean;

  @ApiPropertyOptional({
    default: 70,
    description: 'Risk score threshold (0-100) that triggers step-up MFA',
  })
  @IsOptional()
  @IsInt()
  riskThresholdStepUp?: number;

  @ApiPropertyOptional({
    default: 90,
    description: 'Risk score threshold (0-100) that blocks the login attempt',
  })
  @IsOptional()
  @IsInt()
  riskThresholdBlock?: number;

  // Localisation
  @ApiPropertyOptional({
    default: 'en',
    description:
      'Default locale for this realm: used when nothing else picks a language (after Accept-Language), and for emails to users with no saved locale',
  })
  @IsOptional()
  @IsString()
  defaultLocale?: string;

  @ApiPropertyOptional({
    description:
      'Locales the pages and emails of this realm may use; empty (the default) = every bundled locale',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  supportedLocales?: string[];

  // Legal / registration controls
  @ApiPropertyOptional({
    description: 'URL to the terms-of-service page shown during registration',
  })
  @IsOptional()
  @IsString()
  termsOfServiceUrl?: string;

  @ApiPropertyOptional({
    default: false,
    description:
      'Require admin approval before a self-registered account is activated',
  })
  @IsOptional()
  @IsBoolean()
  registrationApprovalRequired?: boolean;

  @ApiPropertyOptional({
    description:
      'Whitelist of email domains permitted to self-register (empty = all allowed)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedEmailDomains?: string[];

  @ApiPropertyOptional({
    description: 'URL to the privacy policy page shown during registration',
  })
  @IsOptional()
  @IsString()
  privacyPolicyUrl?: string;

  // CAPTCHA configuration
  @ApiPropertyOptional({
    default: false,
    description: 'Enable CAPTCHA protection for registration',
  })
  @IsOptional()
  @IsBoolean()
  captchaEnabled?: boolean;

  @ApiPropertyOptional({
    enum: [...CAPTCHA_PROVIDERS],
    description:
      'CAPTCHA provider to use. Required, with its site key and secret key, when captchaEnabled is true.',
  })
  @IsOptional()
  @IsIn(CAPTCHA_PROVIDERS)
  captchaProvider?: string;

  @ApiPropertyOptional({ description: 'reCAPTCHA site key for v3' })
  @IsOptional()
  @IsString()
  recaptchaSiteKey?: string;

  @ApiPropertyOptional({
    description:
      'reCAPTCHA secret key for v3 verification (write-only: returned as the hidden-value placeholder, which on update means "unchanged")',
  })
  @IsOptional()
  @ValidateIf(
    (o: CreateRealmDto) => o.recaptchaSecretKey !== SECRET_PLACEHOLDER,
  )
  @IsString()
  @NotContains(SECRET_PLACEHOLDER, { message: PLACEHOLDER_TYPED_OVER })
  recaptchaSecretKey?: string;

  @ApiPropertyOptional({ description: 'hCaptcha site key' })
  @IsOptional()
  @IsString()
  hcaptchaSiteKey?: string;

  @ApiPropertyOptional({
    description:
      'hCaptcha secret key for verification (write-only: returned as the hidden-value placeholder, which on update means "unchanged")',
  })
  @IsOptional()
  @ValidateIf((o: CreateRealmDto) => o.hcaptchaSecretKey !== SECRET_PLACEHOLDER)
  @IsString()
  @NotContains(SECRET_PLACEHOLDER, { message: PLACEHOLDER_TYPED_OVER })
  hcaptchaSecretKey?: string;

  @ApiPropertyOptional({
    default: 0.5,
    description: 'Minimum score threshold for reCAPTCHA v3 (0-1)',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  captchaScoreThreshold?: number;

  @ApiPropertyOptional({
    description:
      "Ask for the realm's CAPTCHA on the hosted sign-in page once the client IP or the account has captchaLoginAfterFailures failed sign-ins within failureResetTime. Uses the provider and keys configured for registration (required when true). Default for a new realm: on when it is created with a complete CAPTCHA provider configuration, off otherwise; realms created before 0.18.0 have it off.",
  })
  @IsOptional()
  @IsBoolean()
  captchaOnLogin?: boolean;

  @ApiPropertyOptional({
    default: 3,
    description:
      'Failed sign-ins (of the client IP or of the account, within failureResetTime) after which the sign-in page asks for a CAPTCHA.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  captchaLoginAfterFailures?: number;

  @ApiPropertyOptional({
    default: false,
    description:
      "Ask for the realm's CAPTCHA on every use of the hosted forgot-password page. Uses the provider and keys configured for registration (required when true).",
  })
  @IsOptional()
  @IsBoolean()
  captchaOnResetPassword?: boolean;

  // SCIM provisioning
  @ApiPropertyOptional({
    default: false,
    description: 'Enable SCIM provisioning for this realm',
  })
  @IsOptional()
  @IsBoolean()
  scimEnabled?: boolean;

  @ApiPropertyOptional({
    default: true,
    description:
      'Automatically create users on SCIM provision if they do not exist',
  })
  @IsOptional()
  @IsBoolean()
  scimUserAutocreate?: boolean;

  @ApiPropertyOptional({
    default: true,
    description: 'Sync SCIM group membership changes to realm groups',
  })
  @IsOptional()
  @IsBoolean()
  scimGroupSyncEnabled?: boolean;

  // Event retention
  @ApiPropertyOptional({
    default: 30,
    description: 'Number of days to retain login event records',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  loginEventRetentionDays?: number;

  @ApiPropertyOptional({
    default: 90,
    description: 'Number of days to retain admin event records',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  adminEventRetentionDays?: number;

  // Scheduled signing key rotation (realms/signing-key-schedule.ts)
  @ApiPropertyOptional({
    default: 90,
    minimum: 0,
    maximum: MAX_ROTATION_DAYS,
    description:
      'Rotate the realm signing key every this many days: the next key is published in the JWKS and SAML metadata signingKeyPrePublishHours before it starts signing, and a replaced key is retired after signingKeyRetainDays. 0 turns scheduled rotation off (keys are rotated and retired by hand only). 90 for a new realm; realms created before 0.23.0 keep 0.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_ROTATION_DAYS)
  signingKeyRotationDays?: number;

  @ApiPropertyOptional({
    default: 24,
    minimum: 0,
    maximum: MAX_PRE_PUBLISH_HOURS,
    description:
      'How many hours before it starts signing the next scheduled key is published, so clients and service providers that cache the JWKS or SAML metadata have it in time. Must be shorter than the rotation period.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_PRE_PUBLISH_HOURS)
  signingKeyPrePublishHours?: number;

  @ApiPropertyOptional({
    default: 0,
    minimum: 0,
    maximum: MAX_RETAIN_DAYS,
    description:
      'How many days a replaced key stays published (and verifies what it signed) before the schedule retires it. 0 = automatic: one day more than the longest of accessTokenLifespan, refreshTokenLifespan, ssoSessionMaxLifespanRememberMe and impersonationMaxDuration. A value under that minimum is raised to it. Only applies while scheduled rotation is on.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_RETAIN_DAYS)
  signingKeyRetainDays?: number;

  @ApiPropertyOptional({
    enum: SIGNING_ALGORITHMS,
    default: 'RS256',
    description:
      "The JWS algorithm of the realm's tokens (access tokens, ID tokens, logout tokens, admin console tokens) for clients that do not choose their own (idTokenSignedResponseAlg, accessTokenSignedResponseAlg): RS256, RSA-PSS (PS256, PS384, PS512), ES256 (EC P-256) or EdDSA (Ed25519, RFC 8037). Each token is signed with the current key of that algorithm, so the realm must have one (POST .../keys/rotate with the algorithm); a new realm gets its first key for the chosen algorithm. RS256 by default: every client library supports it, while some do not support EdDSA. SAML always signs with RS256.",
  })
  @IsOptional()
  @IsIn(SIGNING_ALGORITHMS)
  defaultSigningAlg?: SigningAlgorithm;

  // Dynamic client registration (client-registration/)
  @ApiPropertyOptional({
    default: false,
    description:
      'Dynamic client registration (RFC 7591) and client configuration (RFC 7592) at /realms/{realm}/clients-registrations/openid-connect, published as registration_endpoint in discovery. A registration needs an initial access token (/admin/realms/{realm}/clients-initial-access) unless clientRegistrationOpen is also on. Off by default.',
  })
  @IsOptional()
  @IsBoolean()
  clientRegistrationEnabled?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'Open registration: anyone may register a client without an initial access token, within the registration policy. Only applies while clientRegistrationEnabled is on.',
  })
  @IsOptional()
  @IsBoolean()
  clientRegistrationOpen?: boolean;

  @ApiPropertyOptional({
    type: [String],
    enum: [...REGISTRATION_GRANT_TYPES],
    default: DEFAULT_REGISTRATION_GRANT_TYPES,
    description:
      'Registration policy: the grant types a registered client may use (authorization_code, refresh_token, client_credentials and the device grant; never token exchange).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REGISTRATION_GRANT_TYPES.length)
  @IsIn(REGISTRATION_GRANT_TYPES, { each: true })
  clientRegistrationGrantTypes?: string[];

  @ApiPropertyOptional({
    type: [String],
    default: [],
    example: ['app.example.com', '*.apps.example.com', 'localhost'],
    description:
      'Registration policy: the hosts a registered client’s redirect URIs may be on. `*.example.com` matches every subdomain of example.com (not example.com itself). Empty (the default): registered clients may register no redirect URIs, so only grants without one (client_credentials, device). Redirect URIs must be https, or http on a loopback host listed here.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_POLICY_ENTRIES)
  @IsString({ each: true })
  @IsRedirectHostPatterns()
  clientRegistrationRedirectHosts?: string[];

  @ApiPropertyOptional({
    type: [String],
    default: [],
    example: ['orders:read'],
    description:
      'Registration policy: the realm client scopes a registered client may ask for in its `scope` (besides the built-in OpenID Connect scopes, which every client has). Empty (the default): none.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_POLICY_ENTRIES)
  @IsString({ each: true })
  @Matches(CLIENT_SCOPE_NAME_PATTERN, { each: true })
  clientRegistrationScopes?: string[];

  @ApiPropertyOptional({
    type: [String],
    enum: [...REGISTRATION_AUTH_METHODS],
    default: DEFAULT_REGISTRATION_AUTH_METHODS,
    description:
      'Registration policy: the token_endpoint_auth_method values a registered client may use. Default private_key_jwt and client_secret_basic; add `none` to let public clients (apps without a secret) register.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REGISTRATION_AUTH_METHODS.length)
  @IsIn(REGISTRATION_AUTH_METHODS, { each: true })
  clientRegistrationAuthMethods?: string[];

  // Pushed authorization requests (RFC 9126)
  @ApiPropertyOptional({
    default: false,
    description:
      'Require pushed authorization requests (RFC 9126) of every client of the realm: the authorization endpoint then takes only client_id and a request_uri from /realms/{realm}/protocol/openid-connect/ext/par/request, and refuses a plain authorization request. Published as require_pushed_authorization_requests in discovery. A client can also require it for itself. Off by default.',
  })
  @IsOptional()
  @IsBoolean()
  requirePushedAuthorizationRequests?: boolean;

  @ApiPropertyOptional({
    default: PAR_DEFAULT_LIFESPAN,
    minimum: PAR_MIN_LIFESPAN,
    maximum: PAR_MAX_LIFESPAN,
    description:
      'How long a request_uri from the pushed authorization request endpoint is valid, in seconds (Keycloak parRequestUriLifespan). It can be used once, within this time. Default 60, at most 599.',
  })
  @IsOptional()
  @IsInt()
  @Min(PAR_MIN_LIFESPAN)
  @Max(PAR_MAX_LIFESPAN)
  parRequestUriLifespan?: number;

  // User lifecycle
  @ApiPropertyOptional({
    default: 14,
    description:
      'Grace period in days before a soft-deleted user account is permanently removed',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  deletionGracePeriodDays?: number;

  // RFC 8705 certificate client authentication
  @ApiPropertyOptional({
    default: false,
    description:
      'Accept tls_client_auth and self_signed_tls_client_auth for this realm. Takes effect only when the server runs with MTLS_ENABLED=true.',
  })
  @IsOptional()
  @IsBoolean()
  mtlsClientAuthEnabled?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'Also trust the CAs in MTLS_GLOBAL_TRUST_ANCHORS_FILE for tls_client_auth, besides the realm’s own trust anchors.',
  })
  @IsOptional()
  @IsBoolean()
  mtlsTrustGlobalAnchors?: boolean;

  // RFC 9449 §8 DPoP server nonces
  @ApiPropertyOptional({
    default: false,
    description:
      'DPoP proofs at the token endpoint must carry a nonce this server issued (RFC 9449 §8). A proof without a current one is refused with use_dpop_nonce and a DPoP-Nonce header the client retries with; every token response carries a fresh nonce.',
  })
  @IsOptional()
  @IsBoolean()
  dpopNonceRequired?: boolean;
}
