import {
  IsString,
  IsOptional,
  IsBoolean,
  IsEnum,
  IsInt,
  IsArray,
  IsIn,
  ArrayMaxSize,
  Matches,
  MaxLength,
  MinLength,
  registerDecorator,
  ValidationOptions,
  ValidationArguments as _ValidationArguments,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  TOKEN_ENDPOINT_AUTH_METHODS,
  isValidSanDns,
  isValidSanEmail,
  isValidSanIp,
  isValidSanUri,
  isValidSubjectDn,
  type TokenEndpointAuthMethodValue,
} from '../client-auth-settings.js';
import { CLIENT_GRANT_TYPES } from '../grant-types.js';
import {
  clientJwksProblem,
  clientJwksUriProblem,
} from '../../client-auth/client-jwks.js';
import { isResourceUri } from '../../authn-core/resource-indicators.js';
import {
  CLIENT_SCOPE_NAME_PATTERN,
  CLIENT_SCOPE_NAME_RULE,
} from '../../scopes/scope-names.js';
import { isClientBaseUrl } from '../client-base-url.js';
import { normalizeWebOrigin } from '../web-origin.js';
import {
  SIGNING_ALGORITHMS,
  type SigningAlgorithm,
} from '../../crypto/signing-algorithms.js';
import {
  POLICY_ENFORCEMENT_MODES,
  type PolicyEnforcementModeValue,
} from '../../authorization/policy-enforcement.js';

/** A string the predicate accepts. */
function Satisfies(
  predicate: (value: unknown) => boolean,
  description: string,
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'satisfies',
      target: (
        object as { constructor: new (...args: unknown[]) => typeof object }
      ).constructor,
      propertyName,
      options: {
        message: `${propertyName} ${description}`,
        ...validationOptions,
      },
      validator: { validate: (value: unknown) => predicate(value) },
    });
  };
}

/**
 * Rejects arrays that contain the bare wildcard origin '*'.
 *
 * Allowing '*' in webOrigins would instruct the CORS middleware to echo back
 * an Allow-Origin header for every request origin, effectively disabling CORS
 * protection for the entire realm.  Concrete origins must always be specified.
 */
function IsNoWildcardOrigin(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isNoWildcardOrigin',
      target: (
        object as { constructor: new (...args: unknown[]) => typeof object }
      ).constructor,
      propertyName,
      options: {
        message:
          'webOrigins must not contain the wildcard "*". Specify explicit origins instead.',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown): boolean {
          if (!Array.isArray(value)) return true;
          return !(value as unknown[]).some((v) => v === '*');
        },
      },
    });
  };
}

/**
 * Optional, but not nullable: an absent field is skipped, while `null` is
 * validated, and refused by the type check that follows, instead of
 * reaching a non-nullable column as a 500. `@IsOptional()` would let `null`
 * through.
 */
function NotNullIfPresent(): PropertyDecorator {
  return ValidateIf((_object: object, value: unknown) => value !== undefined);
}

export class CreateClientDto {
  @ApiProperty({ example: 'my-frontend' })
  @IsString()
  @MinLength(2)
  clientId!: string;

  @ApiPropertyOptional({ example: 'My Frontend App' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    enum: ['CONFIDENTIAL', 'PUBLIC'],
    default: 'CONFIDENTIAL',
  })
  @IsOptional()
  @IsEnum({ CONFIDENTIAL: 'CONFIDENTIAL', PUBLIC: 'PUBLIC' })
  clientType?: 'CONFIDENTIAL' | 'PUBLIC';

  /**
   * Convenience alias for `clientType: 'PUBLIC'`.
   * When `true` it is equivalent to sending `clientType: 'PUBLIC'`.
   * Ignored when `clientType` is also provided.
   */
  @ApiPropertyOptional({
    description:
      "Shorthand for clientType: 'PUBLIC'. Ignored when clientType is set.",
    example: true,
  })
  @NotNullIfPresent()
  @IsBoolean()
  publicClient?: boolean;

  @ApiPropertyOptional({ default: true })
  @NotNullIfPresent()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    example: ['http://localhost:3000/callback'],
    description:
      'Matched exactly (RFC 9700), except that a loopback IP URI (http://127.0.0.1/..., http://[::1]/...) matches on any port (RFC 8252). No fragments. A trailing `/*` wildcard is accepted only with allowInsecureWildcardRedirectUris.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  redirectUris?: string[];

  @ApiPropertyOptional({
    description:
      'Allowed post_logout_redirect_uri values for RP-Initiated Logout, matched exactly. Falls back to redirectUris when empty.',
    example: ['http://localhost:3000/after-logout'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  postLogoutRedirectUris?: string[];

  @ApiPropertyOptional({
    default: false,
    description:
      'INSECURE, for migration only. Since 0.11.0 redirect URIs (and post-logout redirect URIs) must match a registered value exactly (RFC 9700). When true, a registered entry ending in `/*` also matches any path below it, as before 0.11.0, so any page under that path can receive authorization codes. Set by the 0.11.0 upgrade on clients that already had such an entry; turn it off once they are registered with exact URIs.',
  })
  @NotNullIfPresent()
  @IsBoolean()
  allowInsecureWildcardRedirectUris?: boolean;

  @ApiPropertyOptional({ example: ['http://localhost:3000'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @IsNoWildcardOrigin()
  @Satisfies(
    (value) =>
      !Array.isArray(value) ||
      value.every(
        (origin) => origin === '*' || normalizeWebOrigin(origin) !== null,
      ),
    'must contain only origins such as https://app.example.com, with no path, query or fragment, or "+".',
  )
  webOrigins?: string[];

  @ApiPropertyOptional({
    example: ['authorization_code', 'client_credentials'],
    description:
      'Grant types the client may use: those in discovery grant_types_supported, plus device_code (alias of the device grant URN). The password grant was removed in 1.0: password and urn:ietf:params:oauth:grant-type:mfa-otp are refused.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @IsIn(CLIENT_GRANT_TYPES, {
    each: true,
    message: `each value in grantTypes must be one of: ${CLIENT_GRANT_TYPES.join(', ')}`,
  })
  grantTypes?: string[];

  @ApiPropertyOptional({ default: false })
  @NotNullIfPresent()
  @IsBoolean()
  requireConsent?: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'https://example.com/backchannel-logout',
  })
  @IsOptional()
  @IsString()
  backchannelLogoutUri?: string | null;

  @ApiPropertyOptional({ default: true })
  @NotNullIfPresent()
  @IsBoolean()
  backchannelLogoutSessionRequired?: boolean;

  @ApiPropertyOptional({
    enum: SIGNING_ALGORITHMS,
    nullable: true,
    description:
      "The JWS algorithm of the client's ID tokens and back-channel logout tokens (OIDC Dynamic Client Registration 1.0 §2 id_token_signed_response_alg): RS256, ES256, EdDSA, PS256, PS384 or PS512. The realm must have an active key of it. null (the default) takes the realm's defaultSigningAlg.",
  })
  @IsOptional()
  @IsIn(SIGNING_ALGORITHMS)
  idTokenSignedResponseAlg?: SigningAlgorithm | null;

  @ApiPropertyOptional({
    enum: SIGNING_ALGORITHMS,
    nullable: true,
    description:
      "The JWS algorithm of the client's access tokens: RS256, ES256, EdDSA, PS256, PS384 or PS512. The realm must have an active key of it. null (the default) takes the realm's defaultSigningAlg.",
  })
  @IsOptional()
  @IsIn(SIGNING_ALGORITHMS)
  accessTokenSignedResponseAlg?: SigningAlgorithm | null;

  @ApiPropertyOptional({
    description:
      'Makes the client a resource server (an API). Its RFC 8707 resource identifier: an absolute URI without a fragment, unique in the realm. An access token requested with `resource` set to it has it as its `aud`, and this client may introspect such tokens. `null` (or an empty string) removes it.',
    example: 'https://api.example.com',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Satisfies(
    (v) => v === '' || (typeof v === 'string' && isResourceUri(v)),
    'must be an absolute URI without a fragment',
  )
  resourceIdentifier?: string | null;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    example: ['orders:read', 'orders:write'],
    description:
      'Names of client scopes in this realm that belong to this resource server. Requires a resourceIdentifier. Listing a scope does not grant it to callers.',
  })
  @NotNullIfPresent()
  @IsArray()
  @IsString({ each: true })
  @Matches(CLIENT_SCOPE_NAME_PATTERN, {
    each: true,
    message: `Each name in apiScopes ${CLIENT_SCOPE_NAME_RULE}`,
  })
  apiScopes?: string[];

  @ApiPropertyOptional({
    default: false,
    description:
      'Require at least one granted scope from apiScopes for every access token targeting this resource server. Requires a non-empty apiScopes list.',
  })
  @NotNullIfPresent()
  @IsBoolean()
  requireApiScope?: boolean;

  @ApiPropertyOptional({
    description:
      'The application\'s home page (Keycloak\'s "Home URL", `baseUrl`): an absolute http(s) URL. The account console\'s "My applications" page links to it for the users who may use the client; a client without one is not listed. `null` (or an empty string) removes it.',
    example: 'https://app.example.com',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Satisfies(
    (v) => v === '' || isClientBaseUrl(v),
    'must be an absolute http(s) URL without credentials',
  )
  baseUrl?: string | null;

  @ApiPropertyOptional({
    enum: POLICY_ENFORCEMENT_MODES,
    default: 'DISABLED',
    description:
      "Whether the realm's authorization policies decide if this client gets tokens for a user. DISABLED (the default): they are not checked. PERMISSIVE: an authorization code or token is refused with `access_denied` when a policy denies the user (DENY). ENFORCING: refused unless a policy permits the user (PERMIT); no matching policy refuses too. The policies evaluated are the realm's global ones and those scoped to this client, with action `token` and resource `{ type: 'client', id: <clientId> }`. Checked at the authorization endpoint and at every user grant of the token endpoint, refresh included.",
  })
  @NotNullIfPresent()
  @IsIn(POLICY_ENFORCEMENT_MODES)
  policyEnforcementMode?: PolicyEnforcementModeValue;

  @ApiPropertyOptional({
    description:
      'Minimum Authentication Context Class Reference required before issuing a code for this client. A weaker session requires a hosted challenge or enrolment. If the level cannot be reached, the client receives unmet_authentication_requirements. Use `null` (or omit) for no enforcement.',
    example: 'urn:idenplane:acr:mfa',
  })
  @IsOptional()
  @IsString()
  requiredAcr?: string | null;

  @ApiPropertyOptional({
    description:
      'How long (seconds) a satisfied step-up ACR can be re-used before a fresh challenge is required.',
    example: 300,
  })
  @IsOptional()
  @IsInt()
  stepUpCacheDuration?: number;

  @ApiPropertyOptional({
    enum: TOKEN_ENDPOINT_AUTH_METHODS,
    nullable: true,
    description:
      'RFC 7591 token_endpoint_auth_method. null (default) infers it from clientType: client_secret_basic or client_secret_post for CONFIDENTIAL, none for PUBLIC. tls_client_auth and self_signed_tls_client_auth (RFC 8705) also need MTLS_ENABLED and the realm’s mtlsClientAuthEnabled. private_key_jwt (RFC 7523) needs exactly one of jwks and jwksUri.',
  })
  @IsOptional()
  @IsIn(TOKEN_ENDPOINT_AUTH_METHODS)
  tokenEndpointAuthMethod?: TokenEndpointAuthMethodValue | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'tls_client_auth: the certificate subject, as an RFC 4514 string (most specific RDN first), e.g. "CN=device-1,O=Example,C=US". Compared as parsed RDNs.',
  })
  @IsOptional()
  @Satisfies(isValidSubjectDn, 'must be an RFC 4514 distinguished name')
  tlsClientAuthSubjectDn?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'tls_client_auth: a dNSName the certificate must carry.',
  })
  @IsOptional()
  @Satisfies(isValidSanDns, 'must be a DNS name without wildcards')
  tlsClientAuthSanDns?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'tls_client_auth: a uniformResourceIdentifier the certificate must carry, e.g. a SPIFFE ID.',
  })
  @IsOptional()
  @Satisfies(isValidSanUri, 'must be an absolute URI')
  tlsClientAuthSanUri?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'tls_client_auth: an iPAddress the certificate must carry.',
  })
  @IsOptional()
  @Satisfies(isValidSanIp, 'must be an IPv4 or IPv6 address')
  tlsClientAuthSanIp?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'tls_client_auth: an rfc822Name the certificate must carry.',
  })
  @IsOptional()
  @Satisfies(isValidSanEmail, 'must be an email address')
  tlsClientAuthSanEmail?: string | null;

  @ApiPropertyOptional({
    default: false,
    description:
      'RFC 8705 §3 tls_client_certificate_bound_access_tokens: every access token issued to this client carries cnf.x5t#S256 of the certificate it presented at the token endpoint (any authentication method), and is accepted at userinfo and other resource endpoints only with that certificate. A token request without a certificate is invalid_client. For a PUBLIC client the refresh token is bound too. Needs MTLS_ENABLED and a certificate listener or trusted proxy.',
  })
  @NotNullIfPresent()
  @IsBoolean()
  tlsClientCertificateBoundAccessTokens?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'RFC 9126 §6 require_pushed_authorization_requests: the authorization endpoint takes only client_id and a request_uri this client pushed to /realms/{realm}/protocol/openid-connect/ext/par/request, and refuses a plain authorization request. The realm setting of the same name requires it of every client.',
  })
  @NotNullIfPresent()
  @IsBoolean()
  requirePushedAuthorizationRequests?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'RFC 9101 require_signed_request_object. Authorization requests for this client must contain a signed request object, either sent to the authorization endpoint or submitted through PAR.',
  })
  @NotNullIfPresent()
  @IsBoolean()
  requireSignedRequestObject?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      'RFC 9449 §5.2 dpop_bound_access_tokens: every token request of this client must carry a DPoP proof (invalid_dpop_proof otherwise), so it only ever receives DPoP-bound tokens (cnf.jkt, token_type DPoP). Without it a client still gets DPoP-bound tokens whenever it sends a proof.',
  })
  @NotNullIfPresent()
  @IsBoolean()
  requireDpopBoundTokens?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: 'object',
    additionalProperties: true,
    description:
      'The client’s public signing keys for private_key_jwt and signed request objects as a JWK Set (RFC 7517), e.g. {"keys":[{"kty":"EC","crv":"P-256","x":"…","y":"…","kid":"k1"}]}. RSA (2048 bits or more) and P-256 keys, at most 20, no private members. Use either this or jwksUri.',
  })
  @IsOptional()
  @Satisfies(
    (value) => clientJwksProblem(value) === undefined,
    'must be a JWK Set of public RSA (2048 bits or more) or P-256 signing keys, at most 20, with unique kids',
  )
  jwks?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 'https://app.example.com/.well-known/jwks.json',
    description:
      'URL of the client’s public JWK Set for private_key_jwt and signed request objects. Fetched through the SSRF-safe client, cached for 5 minutes and fetched again (at most every 30 seconds) when a client JWT names an unknown kid. https (http only for a loopback host). Use either this or jwks.',
  })
  @IsOptional()
  @Satisfies(
    (value) => clientJwksUriProblem(value) === undefined,
    'must be an https URL without credentials or fragment (http only for a loopback host)',
  )
  jwksUri?: string | null;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    example: ['orders-api'],
    description:
      'Token exchange (RFC 8693): the client_ids of the clients of the realm this client may exchange an access token for a token to (its `audience`). Empty (the default): it may not exchange. It also needs urn:ietf:params:oauth:grant-type:token-exchange in grantTypes and must be CONFIDENTIAL. Each must be a client of the realm. At most 50.',
  })
  @NotNullIfPresent()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  tokenExchangeAudiences?: string[];
}
