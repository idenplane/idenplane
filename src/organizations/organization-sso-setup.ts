import {
  ResponseTooLargeError,
  SsrfBlockedError,
  resolveSafeTarget,
  safeGet,
} from '../common/security/safe-http-client.js';
import {
  IdpMetadataError,
  MAX_METADATA_SIZE,
  parseIdpMetadata,
} from '../broker/saml/saml-sp-messages.js';
import {
  validateSamlConfig,
  type SamlIdpConfig,
} from '../identity-providers/saml-config.js';
import type { ServerMessageKey } from '../theme/server-messages.js';

/**
 * Reading an organization's identity provider for the organization admin
 * portal: OpenID Connect discovery, the provider's signing keys and SAML
 * metadata.
 *
 * The addresses come from an organization admin, not from the operator, so
 * every fetch goes through the SSRF-safe client with private and loopback
 * addresses refused whatever WEBHOOK_ALLOW_PRIVATE_TARGETS says, and only
 * https is accepted. The endpoints the broker itself calls later (token,
 * userinfo, keys) must resolve to public addresses as well.
 */

/** A setup step failed; `key` is the server message the page shows. */
export class SsoSetupError extends Error {
  constructor(readonly key: ServerMessageKey) {
    super(key);
    this.name = 'SsoSetupError';
  }
}

/** The network side, replaceable in tests. */
export interface SsoHttp {
  /** The body of a 200 answer; otherwise SsoSetupError(`failKey`). */
  get(url: string, accept: string, failKey: ServerMessageKey): Promise<string>;
  /** Throws SsoSetupError unless `url`'s host is a public address. */
  assertPublic(url: string): Promise<void>;
}

/** The largest discovery document or key set read. */
const MAX_JSON_SIZE = 256 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_URL_LENGTH = 2048;
const WELL_KNOWN = '/.well-known/openid-configuration';

export const defaultSsoHttp: SsoHttp = {
  async get(url, accept, failKey) {
    let result;
    try {
      result = await safeGet(
        url,
        { Accept: accept },
        {
          timeoutMs: FETCH_TIMEOUT_MS,
          maxBytes: Math.max(MAX_JSON_SIZE, MAX_METADATA_SIZE),
          allowPrivateTargets: false,
        },
      );
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new SsoSetupError('msgOrgSsoUrlNotPublic');
      }
      if (err instanceof ResponseTooLargeError)
        throw new SsoSetupError(failKey);
      throw new SsoSetupError(failKey);
    }
    if (result.statusCode !== 200) throw new SsoSetupError(failKey);
    return result.body;
  },
  async assertPublic(url) {
    try {
      await resolveSafeTarget(url, false);
    } catch {
      throw new SsoSetupError('msgOrgSsoUrlNotPublic');
    }
  },
};

/** An absolute https URL without credentials or fragment, or null. */
export function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    return null;
  }
  return trimmed;
}

const withoutTrailingSlash = (url: string) => url.replace(/\/+$/, '');

export interface OidcEndpoints {
  /** Where the configuration was read (kept to test the connection). */
  discoveryUrl: string;
  issuer: string;
  authorizationUrl: string;
  tokenUrl: string;
  userinfoUrl: string | null;
  jwksUrl: string;
}

/**
 * The provider's endpoints from its OpenID Connect discovery document.
 * `input` is the issuer or the full discovery URL. The document's issuer
 * must be the one the address names (OpenID Connect Discovery §4.3).
 */
export async function readOidcDiscovery(
  input: unknown,
  http: SsoHttp = defaultSsoHttp,
): Promise<OidcEndpoints> {
  const given = httpsUrl(input);
  if (!given) throw new SsoSetupError('msgOrgSsoDiscoveryInvalid');
  const base = withoutTrailingSlash(given);
  const discoveryUrl = base.endsWith(WELL_KNOWN)
    ? base
    : `${base}${WELL_KNOWN}`;
  const expectedIssuer = discoveryUrl.slice(0, -WELL_KNOWN.length);

  const body = await http.get(
    discoveryUrl,
    'application/json',
    'msgOrgSsoDiscoveryFailed',
  );
  let doc: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    doc = parsed as Record<string, unknown>;
  } catch {
    throw new SsoSetupError('msgOrgSsoDiscoveryFailed');
  }

  const issuer = httpsUrl(doc['issuer']);
  if (!issuer) throw new SsoSetupError('msgOrgSsoDiscoveryInvalid');
  if (withoutTrailingSlash(issuer) !== expectedIssuer) {
    throw new SsoSetupError('msgOrgSsoIssuerMismatch');
  }
  const authorizationUrl = httpsUrl(doc['authorization_endpoint']);
  const tokenUrl = httpsUrl(doc['token_endpoint']);
  const jwksUrl = httpsUrl(doc['jwks_uri']);
  const userinfoUrl =
    doc['userinfo_endpoint'] === undefined
      ? null
      : httpsUrl(doc['userinfo_endpoint']);
  if (
    !authorizationUrl ||
    !tokenUrl ||
    !jwksUrl ||
    (doc['userinfo_endpoint'] !== undefined && !userinfoUrl)
  ) {
    throw new SsoSetupError('msgOrgSsoDiscoveryInvalid');
  }
  // The broker calls these from the server.
  for (const url of [tokenUrl, jwksUrl, userinfoUrl]) {
    if (url) await http.assertPublic(url);
  }
  return {
    discoveryUrl,
    issuer,
    authorizationUrl,
    tokenUrl,
    userinfoUrl,
    jwksUrl,
  };
}

/** How many keys the provider's JWKS has (0 when it has none). */
export async function countJwksKeys(
  jwksUrl: string,
  http: SsoHttp = defaultSsoHttp,
): Promise<number> {
  const url = httpsUrl(jwksUrl);
  if (!url) throw new SsoSetupError('msgOrgSsoTestKeysFailed');
  const body = await http.get(
    url,
    'application/jwk-set+json, application/json',
    'msgOrgSsoTestKeysFailed',
  );
  try {
    const parsed = JSON.parse(body) as { keys?: unknown };
    return Array.isArray(parsed.keys) ? parsed.keys.length : 0;
  } catch {
    throw new SsoSetupError('msgOrgSsoTestKeysFailed');
  }
}

export interface SamlSetup {
  config: SamlIdpConfig;
  /** Where the metadata was read, when it was not pasted. */
  metadataUrl: string | null;
}

/**
 * The SAML settings from the IdP's metadata, fetched from `url` or pasted
 * (`xml`), checked like every SAML provider's settings.
 */
export async function readSamlMetadata(
  input: { url?: unknown; xml?: unknown },
  http: SsoHttp = defaultSsoHttp,
): Promise<SamlSetup> {
  let xml = typeof input.xml === 'string' ? input.xml.trim() : '';
  let metadataUrl: string | null = null;
  if (!xml) {
    metadataUrl = httpsUrl(input.url);
    if (!metadataUrl) throw new SsoSetupError('msgOrgSsoMetadataFailed');
    xml = await http.get(
      metadataUrl,
      'application/samlmetadata+xml, application/xml, text/xml',
      'msgOrgSsoMetadataFailed',
    );
  }
  if (xml.length > MAX_METADATA_SIZE) {
    throw new SsoSetupError('msgOrgSsoMetadataFailed');
  }
  let fields: Record<string, unknown>;
  try {
    fields = { ...parseIdpMetadata(xml) };
  } catch (err) {
    if (err instanceof IdpMetadataError) {
      throw new SsoSetupError('msgOrgSsoMetadataFailed');
    }
    throw err;
  }
  for (const key of Object.keys(fields)) {
    if (fields[key] === undefined) delete fields[key];
  }
  const checked = validateSamlConfig(fields);
  if (!checked.ok) throw new SsoSetupError('msgOrgSsoMetadataFailed');
  return { config: checked.config, metadataUrl };
}
