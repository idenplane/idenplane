import {
  IsString,
  IsOptional,
  IsBoolean,
  IsArray,
  IsObject,
  IsUrl,
  IsIn,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateSamlSpDto {
  @ApiProperty({ example: 'https://sp.example.com/metadata' })
  @IsString()
  @MinLength(1)
  entityId!: string;

  @ApiProperty({ example: 'My Service Provider' })
  @IsString()
  @MinLength(1)
  name!: string;

  @ApiProperty({ example: 'https://sp.example.com/acs' })
  @IsUrl({ require_tld: false })
  acsUrl!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ example: 'https://sp.example.com/slo' })
  @IsOptional()
  @IsUrl({ require_tld: false })
  sloUrl?: string;

  @ApiPropertyOptional({
    enum: ['redirect', 'post'],
    default: 'redirect',
    description:
      'The binding of sloUrl: how LogoutRequests and LogoutResponses reach it (HTTP-Redirect or HTTP-POST)',
  })
  @IsOptional()
  @IsIn(['redirect', 'post'])
  sloBinding?: 'redirect' | 'post';

  @ApiPropertyOptional({
    default: true,
    description:
      'Take part in Single Logout (through the browser) when sloUrl is set: logging out at another service provider, or at Idenplane, logs this one out too',
  })
  @IsOptional()
  @IsBoolean()
  frontchannelLogout?: boolean;

  @ApiPropertyOptional({
    enum: ['rsa-sha256', 'rsa-sha512'],
    default: 'rsa-sha256',
    description:
      'The signature algorithm of the responses, assertions and logout messages Idenplane signs for this service provider',
  })
  @IsOptional()
  @IsIn(['rsa-sha256', 'rsa-sha512'])
  signatureAlgorithm?: 'rsa-sha256' | 'rsa-sha512';

  @ApiPropertyOptional({
    default: false,
    description:
      'Allow IdP-initiated SSO: /realms/{realm}/protocol/saml/clients/{idpInitiatedSsoUrlName} signs the user in and posts an unsolicited Response to acsUrl. Off by default: an unsolicited Response cannot be tied to a request the service provider made.',
  })
  @IsOptional()
  @IsBoolean()
  idpInitiatedSsoEnabled?: boolean;

  @ApiPropertyOptional({
    example: 'my-app',
    description:
      'The {name} of the IdP-initiated SSO link (Keycloak: IDP-Initiated SSO URL name). Letters, digits, ".", "_", "~" and "-".',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._~-]{1,200}$/, {
    message:
      'idpInitiatedSsoUrlName may hold only letters, digits, ".", "_", "~" and "-" (at most 200)',
  })
  idpInitiatedSsoUrlName?: string | null;

  @ApiPropertyOptional({
    description:
      'The RelayState of an IdP-initiated Response when the link has no RelayState parameter',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  idpInitiatedSsoRelayState?: string | null;

  @ApiPropertyOptional({
    description: 'SP X.509 certificate for request verification',
  })
  @IsOptional()
  @IsString()
  certificate?: string;

  @ApiPropertyOptional({
    example: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    default: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  })
  @IsOptional()
  @IsString()
  nameIdFormat?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  signAssertions?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  signResponses?: boolean;

  @ApiPropertyOptional({ example: ['https://sp.example.com/*'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  validRedirectUris?: string[];

  @ApiPropertyOptional({
    example: {
      includeDefaults: true,
      roles: { name: 'Role' },
      groups: { name: 'groups', fullPath: false },
      attributes: [
        { name: 'department', source: 'user-attribute', value: 'department' },
        { name: 'tenant', source: 'static', value: 'acme' },
      ],
    },
    description:
      'What the assertion carries besides the NameID. includeDefaults (true): email, firstName, lastName, username and uid. roles: an attribute listing the realm roles of the user (and their roles of the client clientId). groups: an attribute listing the groups of the user (paths with fullPath). attributes: a static value, or a user field (email, firstName, lastName, username, id) or custom attribute (source user-attribute). Each may set nameFormat: basic (default), uri or unspecified.',
  })
  @IsOptional()
  @IsObject()
  attributeStatements?: Record<string, unknown>;
}
