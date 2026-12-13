import { IsString, IsOptional, IsObject } from 'class-validator';

export class StartRegistrationDto {
  @IsOptional()
  @IsString()
  friendlyName?: string;
}

export class VerifyRegistrationDto {
  @IsObject()
  response: Record<string, any>;

  @IsOptional()
  @IsString()
  friendlyName?: string;
}

export class StartAuthenticationDto {
  @IsOptional()
  @IsString()
  username?: string;
}

export class VerifyAuthenticationDto {
  @IsObject()
  response: Record<string, any>;

  // OAuth params carried through the passkey login flow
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

  // With ENFORCE_ACR_ON_FRESH_LOGIN: what the request asks of `acr`.
  @IsOptional()
  @IsString()
  acr_values?: string;

  @IsOptional()
  @IsString()
  claims?: string;

  // The login page's "remember me" box, as the password form sends it.
  @IsOptional()
  @IsString()
  rememberMe?: string;
}
