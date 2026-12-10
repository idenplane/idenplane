/**
 * Dynamic client registration (RFC 7591): what a registration request may
 * ask for under a realm's registration policy. No database, no network: the
 * service checks the realm's scopes and fetches a `jwks_uri` afterwards.
 */
import { isIP } from 'node:net';
import type { Realm } from '@prisma/client';
import { DEVICE_CODE_GRANT_TYPE } from '../clients/grant-types.js';
import {
  clientJwksProblem,
  clientJwksUriProblem,
} from '../client-auth/client-jwks.js';
import {
  isBuiltInScope,
  isValidClientScopeName,
  splitScopes,
} from '../scopes/scope-names.js';
import {
  isSigningAlgorithm,
  SIGNING_ALGORITHMS,
  type SigningAlgorithm,
} from '../crypto/signing-algorithms.js';

/**
 * The grant types a realm's policy may let registered clients use. Never
 * `password`, token exchange or the API key grant: those stay with clients
 * an admin creates.
 */
export const REGISTRATION_GRANT_TYPES = [
  'authorization_code',
  'refresh_token',
  'client_credentials',
  DEVICE_CODE_GRANT_TYPE,
] as const;

/**
 * The token endpoint auth methods a realm's policy may let registered
 * clients use. The certificate methods need certificates or subject rules an
 * admin registers, so they are not offered.
 */
export const REGISTRATION_AUTH_METHODS = [
  'private_key_jwt',
  'client_secret_basic',
  'client_secret_post',
  'none',
] as const;

export type RegistrationAuthMethod = (typeof REGISTRATION_AUTH_METHODS)[number];

/** The policy defaults (also the database defaults). */
export const DEFAULT_REGISTRATION_GRANT_TYPES = [
  'authorization_code',
  'refresh_token',
];
export const DEFAULT_REGISTRATION_AUTH_METHODS = [
  'private_key_jwt',
  'client_secret_basic',
];

/** How many entries a list in a policy or a registration may have. */
export const MAX_POLICY_ENTRIES = 100;
const MAX_URIS = 20;
const MAX_URI_LENGTH = 2048;
const MAX_TEXT_LENGTH = 255;
const MAX_CONTACTS = 10;

/** The realm's registration policy. */
export type RegistrationPolicy = Pick<
  Realm,
  | 'clientRegistrationGrantTypes'
  | 'clientRegistrationRedirectHosts'
  | 'clientRegistrationScopes'
  | 'clientRegistrationAuthMethods'
>;

/** RFC 7591 §3.2.2 errors, and the HTTP status they are sent with. */
export class RegistrationError extends Error {
  constructor(
    readonly code: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
    this.name = 'RegistrationError';
  }
}

const metadataError = (description: string) =>
  new RegistrationError('invalid_client_metadata', description);
const redirectError = (description: string) =>
  new RegistrationError('invalid_redirect_uri', description);

/** The registered metadata Idenplane keeps but does not use itself. */
export interface StoredRegistrationMetadata {
  client_uri?: string;
  logo_uri?: string;
  tos_uri?: string;
  policy_uri?: string;
  contacts?: string[];
  software_id?: string;
  software_version?: string;
  scope?: string;
  response_types?: string[];
}

/** A registration request that passed the policy. */
export interface ValidatedRegistration {
  clientName: string | null;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: RegistrationAuthMethod;
  /** id_token_signed_response_alg; RS256 when left out (OIDC DCR 1.0 §2). */
  idTokenSignedResponseAlg: SigningAlgorithm;
  jwks: Record<string, unknown> | null;
  jwksUri: string | null;
  /** RFC 9449 §5.2 `dpop_bound_access_tokens` (default false). */
  dpopBoundAccessTokens: boolean;
  /** The realm client scopes (not built-in) the client is given. */
  clientScopes: string[];
  /** RFC 9126 §6 require_pushed_authorization_requests (default false). */
  requirePushedAuthorizationRequests: boolean;
  requireSignedRequestObject: boolean;
  metadata: StoredRegistrationMetadata;
}

// ─── Redirect URI hosts ─────────────────────────────────────────────────────

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** `[::1]` and `::1` alike, lower case. */
function bareHost(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']')
    ? lower.slice(1, -1)
    : lower;
}

/** A DNS label sequence (no wildcard). */
const DNS_NAME = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/;

/**
 * Whether `pattern` may be an entry of a realm's allowed redirect hosts: a
 * host name, an IP address, or `*.` followed by a domain of at least two
 * labels (`*.example.com`, which matches its subdomains, not itself).
 */
export function isValidRedirectHostPattern(pattern: unknown): boolean {
  if (typeof pattern !== 'string' || pattern.length > 253) return false;
  const host = bareHost(pattern);
  if (isIP(host) !== 0) return true;
  if (host.startsWith('*.')) {
    const domain = host.slice(2);
    return DNS_NAME.test(domain) && domain.includes('.');
  }
  return DNS_NAME.test(host);
}

/** Whether a redirect URI's host is one the realm allows. */
export function redirectHostAllowed(
  host: string,
  patterns: readonly string[],
): boolean {
  const h = bareHost(host);
  return patterns.some((p) => {
    const pattern = bareHost(p);
    if (pattern.startsWith('*.')) {
      return h.endsWith(pattern.slice(1)) && h.length > pattern.length - 1;
    }
    return h === pattern;
  });
}

/**
 * Why a redirect URI cannot be registered, or `undefined`: it must be an
 * absolute `https` URI, or `http` on a loopback host (RFC 8252 §7.3), with
 * no fragment, no user info and no wildcard, on a host the realm allows.
 */
export function redirectUriProblem(
  uri: unknown,
  allowedHosts: readonly string[],
): string | undefined {
  if (typeof uri !== 'string' || uri.length === 0) {
    return 'must be a non-empty string';
  }
  if (uri.length > MAX_URI_LENGTH) {
    return `must be at most ${MAX_URI_LENGTH} characters`;
  }
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return `'${uri}' is not an absolute URI`;
  }
  if (uri.includes('#')) return `'${uri}' must not have a fragment`;
  if (uri.includes('*')) return `'${uri}' must not have a wildcard`;
  if (url.username || url.password) {
    return `'${uri}' must not have user information`;
  }
  const host = bareHost(url.hostname);
  if (url.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(host)) {
      return `'${uri}' must use https (http only on a loopback host)`;
    }
  } else if (url.protocol !== 'https:') {
    return `'${uri}' must use https (http only on a loopback host)`;
  }
  if (!redirectHostAllowed(host, allowedHosts)) {
    return allowedHosts.length === 0
      ? 'this realm accepts no redirect URIs from registered clients'
      : `the host of '${uri}' is not one this realm allows`;
  }
  return undefined;
}

// ─── Field readers ──────────────────────────────────────────────────────────

function optionalText(
  body: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) {
    throw metadataError(
      `${name} must be a string of at most ${MAX_TEXT_LENGTH} characters`,
    );
  }
  return value;
}

/** An https URL shown or linked to (client_uri, logo_uri, tos_uri, policy_uri). */
function optionalHttpsUrl(
  body: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > MAX_URI_LENGTH) {
    throw metadataError(`${name} must be an https URL`);
  }
  try {
    if (new URL(value).protocol === 'https:') return value;
  } catch {
    // reported below
  }
  throw metadataError(`${name} must be an https URL`);
}

function stringArray(
  body: Record<string, unknown>,
  name: string,
  max: number,
): string[] | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > max ||
    !value.every((v) => typeof v === 'string')
  ) {
    throw metadataError(`${name} must be an array of at most ${max} strings`);
  }
  return [...new Set(value)];
}

function redirectList(
  body: Record<string, unknown>,
  name: string,
  allowedHosts: readonly string[],
): string[] {
  const value = body[name];
  if (value === undefined || value === null) return [];
  if (
    !Array.isArray(value) ||
    value.length > MAX_URIS ||
    !value.every((v) => typeof v === 'string')
  ) {
    throw redirectError(
      `${name} must be an array of at most ${MAX_URIS} strings`,
    );
  }
  for (const uri of value) {
    const problem = redirectUriProblem(uri, allowedHosts);
    if (problem) throw redirectError(`${name}: ${problem}`);
  }
  return [...new Set(value)];
}

// ─── The request ────────────────────────────────────────────────────────────

/**
 * Checks a registration (or, RFC 7592, an update) request against the
 * realm's policy and returns what it registers. Unknown members are ignored
 * (RFC 7591 §2). Throws RegistrationError.
 *
 * - `grant_types` (default `authorization_code`) and
 *   `token_endpoint_auth_method` (default `client_secret_basic`) must be
 *   ones the policy allows; `none` makes a public client, which cannot use
 *   `client_credentials`.
 * - `response_types` may only be `code`, which goes with
 *   `authorization_code`; that grant needs at least one redirect URI.
 * - Redirect URIs (and `post_logout_redirect_uris`): see redirectUriProblem.
 * - `jwks` and `jwks_uri` are exclusive. One is required with
 *   `private_key_jwt` or `require_signed_request_object: true`.
 * - `dpop_bound_access_tokens` (RFC 9449 §5.2) is a boolean.
 * - `scope`: the built-in OpenID Connect scopes, and the realm client scopes
 *   the policy lists; `realmScopes` are the names that exist in the realm.
 * - `id_token_signed_response_alg` (OpenID Connect Dynamic Client
 *   Registration 1.0 §2; default RS256): an algorithm Idenplane signs with.
 *   Whether the realm has a key of it is the service's check.
 */
export function validateRegistration(
  body: unknown,
  policy: RegistrationPolicy,
  realmScopes: ReadonlySet<string>,
): ValidatedRegistration {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw metadataError('The request body must be a JSON object');
  }
  const b = body as Record<string, unknown>;

  // Grant types and response types.
  const grantTypes = stringArray(b, 'grant_types', 10) ?? [
    'authorization_code',
  ];
  if (grantTypes.length === 0) {
    throw metadataError('grant_types must name at least one grant type');
  }
  for (const grant of grantTypes) {
    if (!policy.clientRegistrationGrantTypes.includes(grant)) {
      throw metadataError(
        `grant_type '${grant}' is not allowed for registered clients of this realm`,
      );
    }
  }
  const usesCode = grantTypes.includes('authorization_code');
  const responseTypes =
    stringArray(b, 'response_types', 5) ?? (usesCode ? ['code'] : []);
  for (const type of responseTypes) {
    if (type !== 'code') {
      throw metadataError(
        `response_type '${type}' is not supported; only 'code' is`,
      );
    }
  }
  if (responseTypes.includes('code') && !usesCode) {
    throw metadataError(
      "response_type 'code' needs the authorization_code grant type",
    );
  }
  if (usesCode && b['response_types'] !== undefined && !responseTypes.length) {
    throw metadataError(
      "the authorization_code grant type needs the response_type 'code'",
    );
  }

  // Authentication.
  const method = b['token_endpoint_auth_method'] ?? 'client_secret_basic';
  if (
    typeof method !== 'string' ||
    !(REGISTRATION_AUTH_METHODS as readonly string[]).includes(method) ||
    !policy.clientRegistrationAuthMethods.includes(method)
  ) {
    throw metadataError(
      `token_endpoint_auth_method ${JSON.stringify(method)} is not allowed for registered clients of this realm; allowed: ${policy.clientRegistrationAuthMethods.join(', ')}`,
    );
  }
  if (method === 'none' && grantTypes.includes('client_credentials')) {
    throw metadataError(
      "a client with token_endpoint_auth_method 'none' cannot use client_credentials",
    );
  }
  const jwksValue = b['jwks'] ?? null;
  const jwksUriValue = b['jwks_uri'] ?? null;
  if (jwksValue !== null && jwksUriValue !== null) {
    throw metadataError('jwks and jwks_uri must not both be present');
  }
  const { require_signed_request_object: requireJar = false } = b;
  if (typeof requireJar !== 'boolean') {
    throw metadataError('require_signed_request_object must be a boolean');
  }
  if (jwksValue === null && jwksUriValue === null) {
    if (method === 'private_key_jwt') {
      throw metadataError('private_key_jwt needs jwks or jwks_uri');
    }
    if (requireJar) {
      throw metadataError(
        'require_signed_request_object needs jwks or jwks_uri',
      );
    }
  }
  const keyProblem =
    jwksValue !== null
      ? clientJwksProblem(jwksValue)
      : jwksUriValue !== null
        ? clientJwksUriProblem(jwksUriValue)
        : undefined;
  if (keyProblem) throw metadataError(keyProblem);
  if (typeof jwksUriValue === 'string' && !jwksUriValue.startsWith('https:')) {
    throw metadataError('jwks_uri must be an https URL');
  }

  // ID token signing algorithm. "none" is never accepted: Idenplane's ID
  // tokens are always signed (§2 allows none only without the code flow's
  // other protections, and only if the OP supports it).
  const idTokenAlg = b['id_token_signed_response_alg'] ?? 'RS256';
  if (!isSigningAlgorithm(idTokenAlg)) {
    throw metadataError(
      `id_token_signed_response_alg ${JSON.stringify(idTokenAlg)} is not supported; supported: ${SIGNING_ALGORITHMS.join(', ')}`,
    );
  }

  // RFC 9449 §5.2: the client always sends DPoP proofs.
  const dpopBound = b['dpop_bound_access_tokens'] ?? false;
  if (typeof dpopBound !== 'boolean') {
    throw metadataError('dpop_bound_access_tokens must be a boolean');
  }

  // Redirect URIs.
  const hosts = policy.clientRegistrationRedirectHosts;
  const redirectUris = redirectList(b, 'redirect_uris', hosts);
  if (usesCode && redirectUris.length === 0) {
    throw redirectError(
      'the authorization_code grant type needs at least one redirect URI',
    );
  }
  const postLogoutRedirectUris = redirectList(
    b,
    'post_logout_redirect_uris',
    hosts,
  );

  // Scopes.
  const scopeValue = b['scope'];
  if (
    scopeValue !== undefined &&
    scopeValue !== null &&
    typeof scopeValue !== 'string'
  ) {
    throw metadataError('scope must be a space-separated string');
  }
  const scopes = splitScopes(
    typeof scopeValue === 'string' ? scopeValue : undefined,
  );
  if (scopes.length > MAX_POLICY_ENTRIES) {
    throw metadataError(`scope names at most ${MAX_POLICY_ENTRIES} scopes`);
  }
  const clientScopes: string[] = [];
  for (const scope of scopes) {
    const validName: boolean = isValidClientScopeName(scope);
    if (!validName) {
      throw metadataError(`'${scope}' is not a valid scope name`);
    }
    if (isBuiltInScope(scope)) continue;
    if (
      !policy.clientRegistrationScopes.includes(scope) ||
      !realmScopes.has(scope)
    ) {
      throw metadataError(
        `scope '${scope}' is not available to registered clients of this realm`,
      );
    }
    clientScopes.push(scope);
  }

  // RFC 9126 §6: the client asks to be served only pushed requests.
  const requirePar = b['require_pushed_authorization_requests'] ?? false;
  if (typeof requirePar !== 'boolean') {
    throw metadataError(
      'require_pushed_authorization_requests must be a boolean',
    );
  }

  // What is only kept and shown.
  const metadata: StoredRegistrationMetadata = {};
  for (const name of [
    'client_uri',
    'logo_uri',
    'tos_uri',
    'policy_uri',
  ] as const) {
    const value = optionalHttpsUrl(b, name);
    if (value !== undefined) metadata[name] = value;
  }
  const contacts = stringArray(b, 'contacts', MAX_CONTACTS);
  if (contacts?.some((c) => c.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(c))) {
    throw metadataError('contacts must be email addresses');
  }
  if (contacts?.length) metadata.contacts = contacts;
  for (const name of ['software_id', 'software_version'] as const) {
    const value = optionalText(b, name);
    if (value !== undefined) metadata[name] = value;
  }
  if (scopes.length > 0) metadata.scope = scopes.join(' ');
  if (b['response_types'] !== undefined)
    metadata.response_types = responseTypes;

  return {
    clientName: optionalText(b, 'client_name') ?? null,
    redirectUris,
    postLogoutRedirectUris,
    grantTypes,
    responseTypes,
    tokenEndpointAuthMethod: method as RegistrationAuthMethod,
    idTokenSignedResponseAlg: idTokenAlg,
    jwks: jwksValue as Record<string, unknown> | null,
    jwksUri: jwksUriValue as string | null,
    dpopBoundAccessTokens: dpopBound,
    clientScopes,
    requirePushedAuthorizationRequests: requirePar,
    requireSignedRequestObject: requireJar,
    metadata,
  };
}

/**
 * Why a realm registration policy cannot be saved, or `undefined` (the
 * admin API, import): only the grant types and auth methods registration
 * offers, valid host patterns and scope names, and lists of reasonable size.
 */
export function registrationPolicyProblem(
  policy: Partial<RegistrationPolicy>,
): string | undefined {
  const lists: Array<[string, unknown, (v: unknown) => boolean]> = [
    [
      'clientRegistrationGrantTypes',
      policy.clientRegistrationGrantTypes,
      (v) => (REGISTRATION_GRANT_TYPES as readonly unknown[]).includes(v),
    ],
    [
      'clientRegistrationAuthMethods',
      policy.clientRegistrationAuthMethods,
      (v) => (REGISTRATION_AUTH_METHODS as readonly unknown[]).includes(v),
    ],
    [
      'clientRegistrationRedirectHosts',
      policy.clientRegistrationRedirectHosts,
      isValidRedirectHostPattern,
    ],
    [
      'clientRegistrationScopes',
      policy.clientRegistrationScopes,
      isValidClientScopeName,
    ],
  ];
  for (const [name, value, valid] of lists) {
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length > MAX_POLICY_ENTRIES) {
      return `${name} must be an array of at most ${MAX_POLICY_ENTRIES} entries`;
    }
    const bad: unknown = value.find((v: unknown) => !valid(v));
    if (bad !== undefined)
      return `${name}: ${JSON.stringify(bad)} is not allowed`;
  }
  return undefined;
}
