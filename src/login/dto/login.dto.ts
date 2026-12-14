import { PartialType } from '@nestjs/swagger';
import {
  IsIn,
  IsObject,
  IsString,
  IsOptional,
  Matches,
  MaxLength,
} from 'class-validator';
import { MAX_WEBAUTHN_ANSWER_LENGTH } from '../webauthn-answer.js';

const NO_HTML = /^[^<>]*$/;
const NO_HTML_MSG = 'must not contain HTML tags';

// NestJS ValidationPipe with forbidNonWhitelisted:true rejects any body
// property that is not explicitly decorated — TypeScript index signatures
// ([key: string]: unknown) are not visible to class-validator and therefore
// do NOT count as a whitelist entry.  Every field the HTML form submits
// must be declared here with @IsOptional() so the pipe accepts it.

export class LoginDto {
  @IsString()
  @Matches(NO_HTML, { message: `username ${NO_HTML_MSG}` })
  username!: string;

  @IsString()
  password!: string;

  // CSRF — the form submits _csrf (double-submit cookie pattern).
  // csrf_token kept for any legacy callers.
  @IsOptional()
  @IsString()
  _csrf?: string;

  @IsOptional()
  @IsString()
  csrf_token?: string;

  // OAuth / OIDC context preserved as hidden form fields so the server can
  // complete the authorization-code flow after successful authentication.
  @IsOptional()
  @IsString()
  client_id?: string;

  @IsOptional()
  @IsString()
  redirect_uri?: string;

  @IsOptional()
  @IsString()
  response_type?: string;

  @IsOptional()
  @IsString()
  response_mode?: string;

  @IsOptional()
  @IsString()
  scope?: string;

  @IsOptional()
  @IsString()
  state?: string;

  @IsOptional()
  @IsString()
  nonce?: string;

  @IsOptional()
  @IsString()
  code_challenge?: string;

  @IsOptional()
  @IsString()
  code_challenge_method?: string;

  // OIDC prompt, carried through the form so a fresh sign-in honours
  // prompt=consent.
  @IsOptional()
  @IsString()
  prompt?: string;

  // RFC 8707 resource indicators (space-separated), carried like prompt.
  @IsOptional()
  @IsString()
  resource?: string;

  // RFC 9449 §10: the DPoP key the authorization code is bound to.
  @IsOptional()
  @IsString()
  dpop_jkt?: string;

  // Risk-assessment device fingerprint (injected by browser-side JS).
  @IsOptional()
  @IsString()
  device_fingerprint?: string;

  // Remember-me checkbox — present as "true" when checked, absent otherwise.
  @IsOptional()
  @IsString()
  rememberMe?: string;

  // What the request asks of `acr`, carried through the form only with
  // ENFORCE_ACR_ON_FRESH_LOGIN (rendered only when present).
  @IsOptional()
  @IsString()
  acr_values?: string;

  @IsOptional()
  @IsString()
  claims?: string;

  // The CAPTCHA widget's answer, posted only while the sign-in page asks for
  // one (after failed sign-ins, with captchaOnLogin). The server reads the
  // field of the realm's provider only.
  @IsOptional()
  @IsString()
  'g-recaptcha-response'?: string;

  @IsOptional()
  @IsString()
  'h-captcha-response'?: string;
}

/** A form that posts nothing but its CSRF token. */
export class CsrfOnlyDto {
  @IsOptional()
  @IsString()
  _csrf?: string;
}

/** The code of a custom flow's `email_otp` step. */
export class EmailOtpDto {
  @IsOptional()
  @IsString()
  _csrf?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9\s]{0,16}$/, { message: 'code must be digits' })
  code?: string;
}

/** The address a custom flow's `magic_link` step sends a link to. */
export class MagicLinkSendDto {
  @IsOptional()
  @IsString()
  _csrf?: string;

  @IsOptional()
  @IsString()
  @Matches(NO_HTML, { message: `email ${NO_HTML_MSG}` })
  email?: string;
}

/**
 * "Email me a sign-in link" / "Email me a code" on the sign-in page: the
 * login form (its buttons post it to `/login/passwordless`), where
 * `passwordless` says which and a password, if typed, is ignored.
 */
export class PasswordlessStartDto extends PartialType(LoginDto) {
  @IsOptional()
  @IsString()
  @IsIn(['link', 'code'])
  passwordless?: string;
}

/** The emailed code of a passwordless sign-in. */
export class PasswordlessCodeDto {
  @IsOptional()
  @IsString()
  _csrf?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9\s]{0,16}$/, { message: 'code must be digits' })
  code?: string;
}

/** The confirmation of an emailed sign-in link (the page it opens). */
export class PasswordlessLinkDto {
  @IsOptional()
  @IsString()
  _csrf?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f.-]{0,200}$/, { message: 'token is malformed' })
  token?: string;
}

// All login-flow forms (TOTP, change-password, etc.) include the same
// OAuth context as hidden inputs so state is preserved across steps.
export class OAuthContextDto {
  @IsOptional()
  @IsString()
  _csrf?: string;

  @IsOptional()
  @IsString()
  csrf_token?: string;

  @IsOptional()
  @IsString()
  client_id?: string;

  @IsOptional()
  @IsString()
  redirect_uri?: string;

  @IsOptional()
  @IsString()
  response_type?: string;

  @IsOptional()
  @IsString()
  response_mode?: string;

  @IsOptional()
  @IsString()
  scope?: string;

  @IsOptional()
  @IsString()
  state?: string;

  @IsOptional()
  @IsString()
  nonce?: string;

  @IsOptional()
  @IsString()
  code_challenge?: string;

  @IsOptional()
  @IsString()
  code_challenge_method?: string;

  // OIDC prompt, carried through the form so a fresh sign-in honours
  // prompt=consent.
  @IsOptional()
  @IsString()
  prompt?: string;

  // RFC 8707 resource indicators (space-separated), carried like prompt.
  @IsOptional()
  @IsString()
  resource?: string;

  // RFC 9449 §10: the DPoP key the authorization code is bound to.
  @IsOptional()
  @IsString()
  dpop_jkt?: string;
}

// Field names match the totp.hbs form: name="code" and name="recoveryCode".
// Either code or recoveryCode must be present; both are optional here because
// the controller decides which path to take at runtime.
export class TotpDto extends OAuthContextDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{6,8}$/, { message: 'OTP code must be 6-8 digits' })
  code?: string;

  @IsOptional()
  @IsString()
  recoveryCode?: string;

  /** A code received by text message. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{6,10}$/, { message: 'SMS code must be 6-10 digits' })
  smsCode?: string;

  /** A code received by email (email codes as a second factor). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{6,8}$/, { message: 'Email code must be 6-8 digits' })
  emailCode?: string;

  /**
   * The answer of a passkey or security key (a WebAuthn assertion as JSON),
   * posted by the second-factor page's script.
   */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_WEBAUTHN_ANSWER_LENGTH)
  webauthnResponse?: string;

  @IsOptional()
  @IsString()
  session_id?: string;
}

// Field names match change-password.hbs: currentPassword, newPassword, confirmPassword.
export class ChangePasswordDto extends OAuthContextDto {
  @IsOptional()
  @IsString()
  token?: string;

  @IsString()
  currentPassword!: string;

  @IsString()
  newPassword!: string;

  @IsOptional()
  @IsString()
  confirmPassword?: string;
}

export class ForgotPasswordDto extends OAuthContextDto {
  @IsString()
  @Matches(NO_HTML, { message: `email ${NO_HTML_MSG}` })
  email!: string;

  // The CAPTCHA widget's answer, with captchaOnResetPassword (the field of
  // the realm's provider is the one read).
  @IsOptional()
  @IsString()
  'g-recaptcha-response'?: string;

  @IsOptional()
  @IsString()
  'h-captcha-response'?: string;
}

// Field names match reset-password.hbs: token, password, confirmPassword.
export class ResetPasswordDto extends OAuthContextDto {
  @IsString()
  token!: string;

  @IsString()
  password!: string;

  @IsOptional()
  @IsString()
  confirmPassword?: string;
}

/**
 * The fields of a custom flow's `plugin` step, posted as `fields[<name>]`.
 * Which names count is the auth-provider plugin's declaration; the rest
 * are ignored (PluginManagerService.authenticateWithProvider).
 */
export class PluginStepDto {
  @IsOptional()
  @IsString()
  _csrf?: string;

  @IsOptional()
  @IsObject()
  fields?: Record<string, unknown>;
}
