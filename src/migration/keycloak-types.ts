/**
 * A credential in a Keycloak realm export. Keycloak 7+ writes `secretData`
 * and `credentialData` (JSON strings); older exports have the hash fields
 * directly on the credential.
 */
export interface KeycloakCredential {
  type: string;
  value?: string;
  /** Keycloak 7+: JSON `{"value":"<base64 hash>","salt":"<base64 salt>"}`. */
  secretData?: string;
  /** Keycloak 7+: JSON `{"hashIterations":n,"algorithm":"pbkdf2-sha256",…}`. */
  credentialData?: string;
  hashedSaltedValue?: string;
  salt?: string;
  hashIterations?: number;
  algorithm?: string;
  temporary?: boolean;
  userLabel?: string;
  /** Lower first: the order Keycloak offers a user's credentials in. */
  priority?: number;
  /** Before Keycloak 7, on `totp`/`hotp` credentials. */
  digits?: number;
  period?: number;
  counter?: number;
}

/** A link of a Keycloak user to an identity provider account. */
export interface KeycloakFederatedIdentity {
  /** The identity provider's alias. */
  identityProvider: string;
  /** The user's id at the identity provider (the `sub`, or SAML NameID). */
  userId: string;
  userName?: string;
}

export interface KeycloakUser {
  username: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  enabled?: boolean;
  emailVerified?: boolean;
  credentials?: KeycloakCredential[];
  realmRoles?: string[];
  clientRoles?: Record<string, string[]>;
  groups?: string[];
  attributes?: Record<string, string[]>;
  federatedIdentities?: KeycloakFederatedIdentity[];
  /** The id of the user storage (LDAP) component the user comes from. */
  federationLink?: string;
}

export interface KeycloakClient {
  clientId: string;
  name?: string;
  enabled?: boolean;
  publicClient?: boolean;
  secret?: string;
  redirectUris?: string[];
  webOrigins?: string[];
  standardFlowEnabled?: boolean;
  implicitFlowEnabled?: boolean;
  directAccessGrantsEnabled?: boolean;
  serviceAccountsEnabled?: boolean;
  consentRequired?: boolean;
  protocol?: string;
  /** "Root URL": what a relative `baseUrl` is resolved against. */
  rootUrl?: string;
  /** "Home URL": the application's home page, absolute or relative to `rootUrl`. */
  baseUrl?: string;
  /** A SAML client's "Master SAML Processing URL". */
  adminUrl?: string;
  /** A SAML client's front-channel (browser) logout; Keycloak's default is true. */
  frontchannelLogout?: boolean;
  /** `client-secret` (default), `client-jwt`, `client-secret-jwt`, `client-x509`. */
  clientAuthenticatorType?: string;
  /** e.g. `use.jwks.url`, `jwks.url`, `jwt.credential.certificate`, `dpop.bound.access.tokens`. */
  attributes?: Record<string, string>;
  defaultClientScopes?: string[];
  optionalClientScopes?: string[];
}

export interface KeycloakRole {
  name: string;
  description?: string;
  composite?: boolean;
  composites?: { realm?: string[]; client?: Record<string, string[]> };
}

export interface KeycloakGroup {
  name: string;
  path?: string;
  subGroups?: KeycloakGroup[];
  realmRoles?: string[];
  clientRoles?: Record<string, string[]>;
}

export interface KeycloakProtocolMapper {
  name: string;
  protocol: string;
  protocolMapper: string;
  consentRequired?: boolean;
  config?: Record<string, string>;
}

export interface KeycloakClientScope {
  name: string;
  description?: string;
  protocol?: string;
  protocolMappers?: KeycloakProtocolMapper[];
}

export interface KeycloakIdentityProvider {
  alias: string;
  providerId: string;
  enabled?: boolean;
  trustEmail?: boolean;
  config?: Record<string, string>;
  displayName?: string;
}

/** A Keycloak identity provider mapper (`identityProviderMappers[]`). */
export interface KeycloakIdentityProviderMapper {
  name?: string;
  identityProviderAlias: string;
  /** e.g. 'saml-user-attribute-idp-mapper' */
  identityProviderMapper: string;
  config?: Record<string, string>;
}

export interface KeycloakSmtpServer {
  host?: string;
  port?: string;
  from?: string;
  fromDisplayName?: string;
  ssl?: string;
  starttls?: string;
  auth?: string;
  /** `basic` (the default) or `token` (OAuth). */
  authType?: string;
  replyTo?: string;
  envelopeFrom?: string;
  user?: string;
  password?: string;
}

/** A Keycloak component (`components` of a realm export), e.g. a client registration policy. */
export interface KeycloakComponent {
  id?: string;
  name?: string;
  providerId?: string;
  /** For client registration policies: `anonymous` or `authenticated`. */
  subType?: string;
  config?: Record<string, string[]>;
  /** E.g. an LDAP provider's mappers, by their provider type. */
  subComponents?: Record<string, KeycloakComponent[]>;
}

/** One step of an authentication flow. */
export interface KeycloakAuthenticationExecution {
  /** The authenticator's provider id, e.g. `auth-otp-form`. */
  authenticator?: string;
  /** True for a sub-flow step (named by `flowAlias`). */
  authenticatorFlow?: boolean;
  flowAlias?: string;
  /** REQUIRED, ALTERNATIVE, CONDITIONAL or DISABLED. */
  requirement?: string;
  priority?: number;
}

export interface KeycloakAuthenticationFlow {
  alias: string;
  providerId?: string;
  topLevel?: boolean;
  builtIn?: boolean;
  authenticationExecutions?: KeycloakAuthenticationExecution[];
}

export interface KeycloakRequiredAction {
  alias: string;
  providerId?: string;
  enabled?: boolean;
  /** Set on every new user. */
  defaultAction?: boolean;
}

export interface KeycloakRealmExport {
  realm: string;
  displayName?: string;
  enabled?: boolean;
  registrationAllowed?: boolean;
  accessTokenLifespan?: number;
  /** The algorithm of the realm's tokens, e.g. RS256, ES256, EdDSA, PS256. */
  defaultSignatureAlgorithm?: string;
  ssoSessionMaxLifespan?: number;
  ssoSessionIdleTimeout?: number;
  /** Whether the login page offers "remember me". */
  rememberMe?: boolean;
  /** 0 = a remembered session lives as long as a normal one. */
  ssoSessionMaxLifespanRememberMe?: number;
  /** 0 = ssoSessionIdleTimeout applies to remembered sessions. */
  ssoSessionIdleTimeoutRememberMe?: number;
  refreshTokenMaxReuse?: number;
  offlineSessionMaxLifespan?: number;
  /** How long a pushed authorization request_uri is valid, in seconds. */
  parRequestUriLifespan?: number | string;
  /** Realm attributes, e.g. `parRequestUriLifespan`, as strings. */
  attributes?: Record<string, string>;
  smtpServer?: KeycloakSmtpServer;
  passwordPolicy?: string;
  bruteForceProtected?: boolean;
  maxFailureWaitSeconds?: number;
  failureFactor?: number;
  /** Off: the realm has one language (defaultLocale, else English). */
  internationalizationEnabled?: boolean;
  supportedLocales?: string[];
  defaultLocale?: string;
  users?: KeycloakUser[];
  clients?: KeycloakClient[];
  roles?: {
    realm?: KeycloakRole[];
    client?: Record<string, KeycloakRole[]>;
  };
  groups?: KeycloakGroup[];
  clientScopes?: KeycloakClientScope[];
  identityProviders?: KeycloakIdentityProvider[];
  identityProviderMappers?: KeycloakIdentityProviderMapper[];
  defaultDefaultClientScopes?: string[];
  defaultOptionalClientScopes?: string[];
  /** By provider type, e.g. the client registration policies. */
  components?: Record<string, KeycloakComponent[]>;
  /** The alias of the flow browser sign-ins run (`browser` by default). */
  browserFlow?: string;
  authenticationFlows?: KeycloakAuthenticationFlow[];
  requiredActions?: KeycloakRequiredAction[];
  /** The WebAuthn (second factor) policy. */
  webAuthnPolicyRpId?: string;
  /** `required`, `preferred`, `discouraged` or `not specified`. */
  webAuthnPolicyUserVerificationRequirement?: string;
  /** The WebAuthn Passwordless (passkey sign-in) policy. */
  webAuthnPolicyPasswordlessRpId?: string;
  webAuthnPolicyPasswordlessUserVerificationRequirement?: string;
}
