import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';

export enum GrantTypeEnum {
  PASSWORD = 'password',
  CLIENT_CREDENTIALS = 'client_credentials',
  REFRESH_TOKEN = 'refresh_token',
  AUTHORIZATION_CODE = 'authorization_code',
  DEVICE_CODE = 'urn:ietf:params:oauth:grant-type:device_code',
  API_KEY = 'urn:idenplane:params:oauth:grant-type:api-key',
  JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer',
}

export class TokenRequestDto {
  @ApiProperty({
    description: 'OAuth2 grant type',
    enum: [
      'password',
      'client_credentials',
      'refresh_token',
      'authorization_code',
      'urn:ietf:params:oauth:grant-type:device_code',
      'urn:idenplane:params:oauth:grant-type:api-key',
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    ],
    example: 'client_credentials',
  })
  @IsEnum(GrantTypeEnum)
  grant_type!: GrantTypeEnum;

  @ApiPropertyOptional({
    description: 'Client identifier',
    example: 'my-app',
  })
  client_id?: string;

  @ApiPropertyOptional({
    description: 'Client secret',
    example: 'my-client-secret',
  })
  client_secret?: string;

  @ApiPropertyOptional({
    description: 'Username (for password grant)',
    example: 'john',
  })
  username?: string;

  @ApiPropertyOptional({
    description: 'Password (for password grant)',
    example: 'secret',
  })
  password?: string;

  @ApiPropertyOptional({
    description: 'Refresh token (for refresh_token grant)',
  })
  refresh_token?: string;

  @ApiPropertyOptional({
    description: 'Authorization code (for authorization_code grant)',
  })
  code?: string;

  @ApiPropertyOptional({
    description: 'Redirect URI (for authorization_code grant)',
    example: 'http://localhost:3000/callback',
  })
  redirect_uri?: string;

  @ApiPropertyOptional({
    description: 'PKCE code verifier (for authorization_code grant with PKCE)',
  })
  code_verifier?: string;

  @ApiPropertyOptional({
    description: 'Device code (for device_code grant)',
  })
  device_code?: string;

  @ApiPropertyOptional({
    description:
      'The API key of a service account or of an NHI identity (for the urn:idenplane:params:oauth:grant-type:api-key grant)',
  })
  api_key?: string;

  @ApiPropertyOptional({
    description:
      'A JWT signed by an NHI identity with a key of one of its JWT credentials (for the urn:ietf:params:oauth:grant-type:jwt-bearer grant, RFC 7523)',
  })
  assertion?: string;

  @ApiPropertyOptional({
    description: 'Requested scopes (space-separated)',
    example: 'openid profile email',
  })
  scope?: string;

  @ApiPropertyOptional({
    description: 'TOTP code (when MFA is required)',
    example: '123456',
  })
  totp?: string;

  @ApiPropertyOptional({
    description:
      'MFA token (when MFA is required, returned from initial auth attempt)',
  })
  mfa_token?: string;
}
