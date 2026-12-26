export type EmailProviderType =
  'none' | 'smtp' | 'resend' | 'sendgrid' | 'mailgun' | 'postmark';

export interface EmailProviderConfig {
  resend?: { apiKey: string; from: string };
  sendgrid?: { apiKey: string; from: string };
  mailgun?: {
    apiKey: string;
    domain: string;
    from: string;
    region: 'us' | 'eu';
  };
  postmark?: { serverToken: string; from: string };
}

export type SmsProviderType =
  'none' | 'twilio' | 'vonage' | 'aws-sns' | 'webhook';

export interface SmsProviderConfig {
  // Twilio
  twilioAccountSid?: string;
  twilioAuthToken?: string;
  // Vonage
  vonageApiKey?: string;
  vonageApiSecret?: string;
  // AWS SNS
  awsAccessKeyId?: string;
  awsSecretAccessKey?: string;
  awsRegion?: string;
  // Webhook
  webhookUrl?: string;
  webhookHeaders?: string;
  webhookTimeout?: number;
}

export interface Realm {
  id: string;
  name: string;
  displayName: string | null;
  enabled: boolean;
  accessTokenLifespan: number;
  refreshTokenLifespan: number;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUser: string | null;
  smtpPassword: string | null;
  smtpFrom: string | null;
  smtpSecure: boolean;
  emailProvider?: EmailProviderType;
  emailProviderConfig?: EmailProviderConfig | null;
  passwordMinLength: number;
  passwordRequireUppercase: boolean;
  passwordRequireLowercase: boolean;
  passwordRequireDigits: boolean;
  passwordRequireSpecialChars: boolean;
  passwordHistoryCount: number;
  passwordMaxAgeDays: number;
  passwordBreachCheck?: boolean;
  passwordBreachMinCount?: number;
  bruteForceEnabled: boolean;
  maxLoginFailures: number;
  lockoutDuration: number;
  failureResetTime: number;
  permanentLockoutAfter: number;
  ipLockoutEnabled?: boolean;
  ipLockoutMaxFailures?: number;
  ipLockoutWindow?: number;
  ipLockoutDuration?: number;
  registrationAllowed: boolean;
  registrationApprovalRequired: boolean;
  requireEmailVerification: boolean;
  allowedEmailDomains: string[];
  termsOfServiceUrl: string;
  privacyPolicyUrl: string;
  captchaEnabled: boolean;
  captchaProvider: string;
  recaptchaSiteKey: string;
  recaptchaSecretKey: string;
  hcaptchaSiteKey: string;
  hcaptchaSecretKey: string;
  captchaScoreThreshold: number;
  captchaOnLogin?: boolean;
  captchaLoginAfterFailures?: number;
  captchaOnResetPassword?: boolean;
  mfaRequired: boolean;
  webAuthnEnabled: boolean;
  webAuthnRpName: string | null;
  webAuthnRpId: string | null;
  webAuthnUserVerificationRequired: boolean;
  webAuthnMfaEnabled?: boolean;
  emailMfaEnabled?: boolean;
  smsMfaEnabled?: boolean;
  smsProvider?: SmsProviderType;
  smsFrom?: string | null;
  smsProviderConfig?: SmsProviderConfig;
  otpLength?: number;
  otpExpirySeconds?: number;
  smsMaxRequestsPerUser?: number;
  smsRateLimitWindow?: number;
  offlineTokenLifespan: number;
  eventsEnabled: boolean;
  eventsExpiration: number;
  adminEventsEnabled: boolean;
  loginEventRetentionDays?: number;
  adminEventRetentionDays?: number;
  /** Scheduled signing key rotation: a new key every this many days (0 = off). */
  signingKeyRotationDays?: number;
  /** The next key is published this many hours before it signs. */
  signingKeyPrePublishHours?: number;
  /** A replaced key stays published this many days (0 = automatic). */
  signingKeyRetainDays?: number;
  /** The algorithm tokens are signed with unless a client chooses another. Default RS256. */
  defaultSigningAlg?: SigningAlgorithm;
  /** Dynamic client registration (RFC 7591/7592); off by default. */
  clientRegistrationEnabled?: boolean;
  /** Registration without an initial access token. */
  clientRegistrationOpen?: boolean;
  /** Registration policy: grant types a registered client may use. */
  clientRegistrationGrantTypes?: string[];
  /** Registration policy: redirect URI hosts (`*.example.com` for subdomains); empty = none. */
  clientRegistrationRedirectHosts?: string[];
  /** Registration policy: realm client scopes a registered client may ask for. */
  clientRegistrationScopes?: string[];
  /** Registration policy: token endpoint auth methods a registered client may use. */
  clientRegistrationAuthMethods?: string[];
  /** RFC 9126: every client must use pushed authorization requests. */
  requirePushedAuthorizationRequests?: boolean;
  /** How long a pushed request_uri is valid, in seconds (10 to 599). */
  parRequestUriLifespan?: number;
  deletionGracePeriodDays?: number;
  maxSessionsPerUser?: number;
  ssoSessionIdleTimeout?: number;
  ssoSessionMaxLifespanRememberMe?: number;
  ssoSessionIdleTimeoutRememberMe?: number;
  /** RFC 9449 §8: the token endpoint asks for a server-provided DPoP nonce. */
  dpopNonceRequired?: boolean;
  adaptiveAuthEnabled?: boolean;
  riskThresholdStepUp?: number;
  riskThresholdBlock?: number;
  rateLimitEnabled: boolean;
  clientRateLimitPerMinute: number;
  clientRateLimitPerHour: number;
  userRateLimitPerMinute: number;
  userRateLimitPerHour: number;
  ipRateLimitPerMinute: number;
  ipRateLimitPerHour: number;
  impersonationEnabled: boolean;
  impersonationMaxDuration: number;
  defaultLocale: string;
  supportedLocales: string[];
  scimUserAutocreate?: boolean;
  scimGroupSyncEnabled?: boolean;
  themeName: string;
  theme: RealmTheme | null;
  loginTheme: string;
  accountTheme: string;
  emailTheme: string;
  magicLinkEnabled: boolean;
  magicLinkExpirySeconds: number;
  magicLinkRateLimitPerEmail: number;
  magicLinkRateLimitWindowSeconds: number;
  magicLinkEmailSubject: string | null;
  magicLinkEmailTemplate: string | null;
  emailOtpLoginEnabled?: boolean;
  orgAdminPortalEnabled?: boolean;
  /** Minutes since sign-in within which SSO and MFA changes are allowed in the portal; 0: off. */
  orgAdminReauthMinutes?: number;
  scimEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RealmTheme {
  logoUrl?: string;
  faviconUrl?: string;
  primaryColor?: string;
  primaryHoverColor?: string;
  backgroundColor?: string;
  cardColor?: string;
  textColor?: string;
  customCss?: string;
  appTitle?: string;
}

export interface User {
  id: string;
  realmId: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  firstName: string | null;
  lastName: string | null;
  enabled: boolean;
  /** The user's saved language (pages and emails); null: the realm's default. */
  locale?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** RFC 7591 token_endpoint_auth_method values the server accepts. */
export type TokenEndpointAuthMethod =
  | 'client_secret_basic'
  | 'client_secret_post'
  | 'none'
  | 'tls_client_auth'
  | 'self_signed_tls_client_auth'
  | 'private_key_jwt';

export type PolicyEnforcementMode = 'DISABLED' | 'PERMISSIVE' | 'ENFORCING';

/** The algorithms a realm can sign tokens with: RSA, EC P-256 and Ed25519 (RFC 8037). */
export const SIGNING_ALGORITHMS = [
  'RS256',
  'ES256',
  'EdDSA',
  'PS256',
  'PS384',
  'PS512',
] as const;
export type SigningAlgorithm = (typeof SIGNING_ALGORITHMS)[number];

export interface Client {
  id: string;
  realmId: string;
  clientId: string;
  clientType: 'CONFIDENTIAL' | 'PUBLIC';
  clientSecret?: string;
  name: string | null;
  description: string | null;
  enabled: boolean;
  redirectUris: string[];
  postLogoutRedirectUris?: string[];
  /**
   * INSECURE, legacy. When true, a redirect URI ending in `/*` matches any
   * path below it (pre-0.11.0 behaviour).
   */
  allowInsecureWildcardRedirectUris?: boolean;
  webOrigins: string[];
  grantTypes: string[];
  requireConsent: boolean;
  /** RFC 9126: the client must use pushed authorization requests. */
  requirePushedAuthorizationRequests?: boolean;
  requireSignedRequestObject?: boolean;
  backchannelLogoutUri: string | null;
  backchannelLogoutSessionRequired: boolean;
  /** The algorithm of this client's ID tokens (and logout tokens); null = the realm default. */
  idTokenSignedResponseAlg?: SigningAlgorithm | null;
  /** The algorithm of this client's access tokens; null = the realm default. */
  accessTokenSignedResponseAlg?: SigningAlgorithm | null;
  /**
   * Set on a resource server (an API): its RFC 8707 resource identifier. A
   * token requested with `resource` set to it has it as its `aud`.
   */
  resourceIdentifier?: string | null;
  apiScopes?: string[];
  requireApiScope?: boolean;
  /** The application's home page, linked from the account console's "My applications". */
  baseUrl?: string | null;
  /**
   * Whether the realm's authorization policies decide if this client gets
   * tokens for a user: DISABLED (default), PERMISSIVE (refused on DENY) or
   * ENFORCING (issued only on PERMIT).
   */
  policyEnforcementMode?: PolicyEnforcementMode;
  serviceAccountUserId: string | null;
  /** null: inferred from clientType (a secret method, or none). */
  tokenEndpointAuthMethod?: TokenEndpointAuthMethod | null;
  /** private_key_jwt: the client’s public keys, inline. */
  jwks?: Record<string, unknown> | null;
  /** private_key_jwt: where the client publishes its public keys. */
  jwksUri?: string | null;
  /** Set for the OAuth client of an NHI identity (managed there). */
  nhiIdentityId?: string | null;
  /** Token exchange (RFC 8693): client_ids this client may exchange tokens for. */
  tokenExchangeAudiences?: string[];
  /** Registered through dynamic client registration (RFC 7591). */
  dynamicallyRegistered?: boolean;
  /**
   * RFC 9449 §5.2: every token request must carry a DPoP proof, so all
   * access tokens are DPoP-bound. Off by default.
   */
  requireDpopBoundTokens?: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * An application Idenplane protects at the reverse proxy rather than inside the
 * application's own code. See src/proxy-auth on the server.
 */
export interface ProxyApplication {
  id: string;
  realmId: string;
  slug: string;
  name: string;
  enabled: boolean;
  clientId: string;
  allowedRedirectUris: string[];
  cookieDomain: string;
  cookieTtl: number;
  userHeader: string;
  emailHeader: string;
  nameHeader: string;
  groupsHeader: string;
  /** Realm role names, or `<clientId>:<role>` for a client role. */
  allowedRoles: string[];
  /** Group names, or paths such as `/engineering/backend`. */
  allowedGroups: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * What the admin API returns for a proxy application. `callbackUrl` has to be
 * registered on the OAuth client for login to complete, and
 * `callbackRegistered` says whether it currently is — without surfacing that,
 * the first symptom of a missed step is a redirect_uri mismatch at the end of a
 * login the admin has already gone through.
 */
export interface ProxyApplicationView {
  application: ProxyApplication;
  callbackUrl: string;
  callbackRegistered: boolean;
}

export interface CreateProxyApplicationInput {
  slug: string;
  name: string;
  /** The `clientId` of the OAuth client, not its database id. */
  clientId: string;
  allowedRedirectUris: string[];
  cookieDomain: string;
  cookieTtl?: number;
  enabled?: boolean;
  userHeader?: string;
  emailHeader?: string;
  nameHeader?: string;
  groupsHeader?: string;
  allowedRoles?: string[];
  allowedGroups?: string[];
}

/** Everything except `slug`, which is immutable: it is baked into the proxy config. */
export type UpdateProxyApplicationInput = Partial<
  Omit<CreateProxyApplicationInput, 'slug'>
>;

export interface Role {
  id: string;
  realmId: string;
  clientId: string | null;
  name: string;
  description: string | null;
  requireMfa?: boolean;
  /** Set by role lists: whether the role contains other roles. */
  composite?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IdentityProvider {
  id: string;
  realmId: string;
  alias: string;
  displayName: string | null;
  enabled: boolean;
  providerType: string;
  clientId: string;
  clientSecret: string;
  authorizationUrl: string;
  tokenUrl: string;
  userinfoUrl: string | null;
  jwksUrl: string | null;
  issuer: string | null;
  defaultScopes: string;
  trustEmail: boolean;
  linkOnly: boolean;
  syncUserProfile: boolean;
  /** The settings of a `saml` provider; null for oidc/oauth2. */
  samlConfig?: SamlIdpConfig | null;
  /** For a `saml` provider: what to register at the IdP. */
  samlSp?: SamlSpEndpoints;
  createdAt: string;
  updatedAt: string;
}

/**
 * What a sign-in through an identity provider grants or copies: a role, a
 * group membership, or an attribute, from a claim (OIDC) or attribute (SAML).
 */
export interface IdentityProviderMapper {
  id: string;
  identityProviderId: string;
  name: string;
  /** role | group | attribute */
  mapperType: string;
  /** FORCE (every sign-in) | IMPORT (first sign-in only) */
  syncMode: string;
  claim: string | null;
  claimValue: string | null;
  /** claimValue is a pattern a value must match in full. */
  claimValueRegex?: boolean;
  target: string;
  targetClientId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A SAML identity provider's settings (Idenplane as the SP). */
export interface SamlIdpConfig {
  entityId: string;
  ssoUrl: string;
  ssoBinding: 'redirect' | 'post';
  signingCertificates: string[];
  nameIdFormat: string;
  signAuthnRequests: boolean;
  wantAssertionsSigned: boolean;
  wantResponseSigned: boolean;
  allowSha1: boolean;
  /** Refuse assertions that are not encrypted (default false). */
  wantAssertionsEncrypted: boolean;
  /** Accept RSA PKCS#1 v1.5 key transport in encrypted assertions (default false). */
  allowRsa15KeyTransport: boolean;
  sloUrl: string | null;
  /** How logout messages reach `sloUrl` (default `redirect`). */
  sloBinding: 'redirect' | 'post';
  clockSkewSeconds: number;
  subjectAttribute: string | null;
  usernameSource: 'nameId' | 'email' | 'attribute';
  attributes: {
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    username?: string | null;
  };
}

/** The service-provider endpoints of a SAML identity provider. */
export interface SamlSpEndpoints {
  entityId: string;
  acsUrl: string;
  metadataUrl: string;
  /** Single Logout endpoint (older servers do not send it). */
  sloUrl?: string;
}

/** What IdP metadata fills in, from POST …/identity-providers/saml-metadata. */
export interface SamlMetadataFields {
  entityId: string;
  ssoUrl: string;
  ssoBinding: 'redirect' | 'post';
  signingCertificates: string[];
  nameIdFormat: string;
  sloUrl: string | null;
  sloBinding?: 'redirect' | 'post';
  signAuthnRequests?: boolean;
}

export interface SamlServiceProvider {
  id: string;
  realmId: string;
  entityId: string;
  name: string;
  enabled: boolean;
  acsUrl: string;
  sloUrl: string | null;
  certificate: string | null;
  nameIdFormat: string;
  signAssertions: boolean;
  signResponses: boolean;
  attributeStatements: SamlAttributeStatements;
  validRedirectUris: string[];
  /** The binding of `sloUrl` (default `redirect`). */
  sloBinding: 'redirect' | 'post';
  /** Takes part in Single Logout when `sloUrl` is set (default true). */
  frontchannelLogout: boolean;
  /** How Idenplane signs for this SP (default `rsa-sha256`). */
  signatureAlgorithm: 'rsa-sha256' | 'rsa-sha512';
  /** IdP-initiated SSO (an unsolicited Response); off by default. */
  idpInitiatedSsoEnabled: boolean;
  /** The `{name}` of `/realms/{realm}/protocol/saml/clients/{name}`. */
  idpInitiatedSsoUrlName: string | null;
  /** The RelayState of an IdP-initiated Response when the link names none. */
  idpInitiatedSsoRelayState: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The service provider fields SP metadata fills (nothing is stored). */
export interface SamlSpMetadataFields {
  entityId: string;
  acsUrl: string;
  validRedirectUris: string[];
  sloUrl: string | null;
  sloBinding: 'redirect' | 'post';
  certificate: string | null;
  nameIdFormat: string;
  signAssertions?: boolean;
}

/** What reading SP metadata returns: the fields, and what to check by hand. */
export interface SamlSpMetadataImport {
  fields: SamlSpMetadataFields;
  warnings: string[];
}

/** What a SAML service provider's assertions carry besides the NameID. */
export interface SamlAttributeStatements {
  /** email, firstName, lastName, username, uid (default true). */
  includeDefaults?: boolean;
  roles?: {
    name: string;
    clientId?: string | null;
    nameFormat?: string;
  } | null;
  groups?: { name: string; fullPath?: boolean; nameFormat?: string } | null;
  attributes?: {
    name: string;
    source: 'static' | 'user-attribute';
    value: string;
    nameFormat?: string;
  }[];
}

export interface Group {
  id: string;
  realmId: string;
  name: string;
  description: string | null;
  parentId: string | null;
  requireMfa?: boolean;
  createdAt: string;
  updatedAt: string;
  children?: Group[];
  _count?: { userGroups: number; groupRoles: number };
}

export interface ClientScope {
  id: string;
  realmId: string;
  name: string;
  description: string | null;
  protocol: string;
  builtIn: boolean;
  createdAt: string;
  updatedAt: string;
  protocolMappers?: ProtocolMapper[];
}

export interface ProtocolMapper {
  id: string;
  clientScopeId: string;
  name: string;
  protocol: string;
  mapperType: string;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineSession {
  id: string;
  sessionId: string;
  sessionStarted: string;
  expiresAt: string;
  createdAt: string;
}

export interface UserFederation {
  id: string;
  realmId: string;
  name: string;
  providerType: string;
  enabled: boolean;
  priority: number;
  connectionUrl: string;
  bindDn: string;
  bindCredential: string;
  startTls: boolean;
  connectionTimeout: number;
  usersDn: string;
  userObjectClass: string;
  usernameLdapAttr: string;
  rdnLdapAttr: string;
  uuidLdapAttr: string;
  searchFilter: string | null;
  /** on_demand | full | changed */
  syncMode: string;
  syncPeriod: number;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  /** Whether the last sync succeeded; null when it never ran. */
  lastSyncOk?: boolean | null;
  lastSuccessfulSyncAt?: string | null;
  importEnabled: boolean;
  /** READ_ONLY | WRITABLE (writes profile and password changes to LDAP). */
  editMode: string;
  /**
   * With WRITABLE: new users get an LDAP entry, and deleting or renaming a
   * linked user deletes or renames it (Keycloak's "sync registrations").
   */
  syncRegistrations?: boolean;
  /** disable | ignore: what a full sync does with users gone from LDAP. */
  removeMissing?: string;
  pageSize?: number;
  mappers?: UserFederationMapper[];
  createdAt: string;
  updatedAt: string;
}

export interface UserFederationMapper {
  id: string;
  federationId: string;
  name: string;
  /** user-attribute-ldap-mapper | group-ldap-mapper */
  mapperType: string;
  ldapAttribute: string;
  userAttribute: string;
  config: Record<string, unknown>;
  createdAt: string;
}

export interface LdapSyncResult {
  mode: 'full' | 'changed';
  total: number;
  added: number;
  updated: number;
  disabled: number;
  skipped: number;
  failed: number;
  groups: {
    created: number;
    membershipsAdded: number;
    membershipsRemoved: number;
  } | null;
  message: string;
  synced: number;
}

export interface MagicLinkSettings {
  enabled: boolean;
  expirySeconds: number;
  rateLimitPerEmail: number;
  rateLimitWindowSeconds: number;
  emailSubject: string | null;
  emailTemplate: string | null;
  emailOtpLoginEnabled: boolean;
}

export type NhiIdentityType =
  'IOT_DEVICE' | 'AI_AGENT' | 'SERVICE' | 'MACHINE_TO_MACHINE';
export type NhiLifecycleStatus =
  'PROVISIONING' | 'ACTIVE' | 'SUSPENDED' | 'DECOMMISSIONED';
/** The server's NhiCredentialType. Only API_KEY and CERTIFICATE authenticate. */
export type NhiCredentialType =
  'API_KEY' | 'CERTIFICATE' | 'JWT' | 'OAUTH' | 'MTLS';

export interface NhiIdentity {
  id: string;
  realmId: string;
  name: string;
  description: string | null;
  identityType: NhiIdentityType;
  lifecycleStatus: NhiLifecycleStatus;
  enabled: boolean;
  permissionScopes: string[];
  tags: string[];
  agentPurpose: string | null;
  certificateFingerprint: string | null;
  certificateSubject: string | null;
  certificateNotBefore: string | null;
  certificateNotAfter: string | null;
  suspendedAt: string | null;
  decommissionedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** How a certificate credential authenticates its identity's OAuth client (RFC 8705). */
export type NhiTlsAuthMode = 'SELF_SIGNED' | 'PKI';

/** Computed by the server; only `active` and `grace` authenticate. */
export type NhiCredentialStatus =
  | 'active'
  | 'grace'
  | 'revoked'
  | 'expired'
  | 'not_yet_valid'
  | 'disabled'
  | 'identity_inactive';

export interface NhiCredential {
  id: string;
  name: string;
  credentialType: NhiCredentialType;
  keyPrefix: string | null;
  /** API_KEY and OAUTH secrets: returned once, by create and rotate only. */
  plainKey?: string;
  expiresAt: string | null;
  revoked: boolean;
  enabled: boolean;
  rotationRequired: boolean;
  tlsAuthMode?: NhiTlsAuthMode | null;
  /** `null` for credentials without a TLS mode (API keys, legacy certificates). */
  status?: NhiCredentialStatus | null;
  certThumbprintS256?: string | null;
  certSubject?: string | null;
  certNotAfter?: string | null;
  supersededById?: string | null;
  rotationGraceUntil?: string | null;
}

export interface NhiCredentialPolicy {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  priority: number;
  credentialType: NhiCredentialType;
  rotationIntervalDays: number;
  rotationBeforeDays: number;
  autoRotate: boolean;
  maxCredentialAgeDays: number;
  maxRequestsPerDay: number;
  maxRequestsPerMonth: number;
  rateLimitPerMinute: number;
  requireCertificate: boolean;
  requireIpRestriction: boolean;
  requireAuditLogging: boolean;
  /** Seconds a rotated certificate credential keeps authenticating. */
  rotationOverlapSeconds?: number;
  createdAt: string;
  updatedAt: string;
}

export interface NhiUsageStats {
  identityId: string;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  lastUsedAt: string | null;
  averageRequestsPerDay: number;
  peakRequestsPerDay: number;
}

export interface NhiAuditLog {
  id: string;
  nhiIdentityId: string;
  action: string;
  success: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ConsentCategory {
  id: string;
  realmId: string;
  /** Stable, unique-per-realm identifier (immutable in practice). */
  key: string;
  /** Human-readable label. */
  displayName: string;
  description: string | null;
  required: boolean;
  configurableByUser: boolean;
  showInAccountPortal: boolean;
  order: number;
  enabled: boolean;
  /**
   * OIDC scope names this category governs. Empty falls back to the convention
   * that the category governs the scope whose name equals its `key`.
   */
  scopes: string[];
  createdAt: string;
  updatedAt: string;
}
