import { isValidRedirectHostPattern } from '../client-registration/client-registration-policy.js';
import { TOKEN_EXCHANGE_GRANT_TYPE } from '../clients/grant-types.js';
import { isValidClientScopeName } from '../scopes/scope-names.js';
import { isClientBaseUrl } from '../clients/client-base-url.js';
import type { KeycloakClient, KeycloakRealmExport } from './keycloak-types.js';

/** Keycloak's provider type of client registration policies. */
export const KEYCLOAK_REGISTRATION_POLICY =
  'org.keycloak.services.clientregistration.policy.ClientRegistrationPolicy';

/** What a Keycloak realm's client registration policies become. */
export interface KeycloakRegistrationPolicy {
  settings: {
    clientRegistrationRedirectHosts?: string[];
    clientRegistrationScopes?: string[];
  };
  warning?: string;
}

/**
 * Maps the realm's client registration policies (its `components`) to
 * Idenplane's registration policy:
 *
 * - "Trusted Hosts" (`trusted-hosts`) of anonymous registration: its hosts
 *   become the allowed redirect URI hosts (`clientRegistrationRedirectHosts`);
 * - "Allowed Client Scopes" (`allowed-client-templates`): its scopes become
 *   the scopes registered clients may ask for (`clientRegistrationScopes`).
 *
 * Registration itself stays off (Keycloak's is always on): the report says
 * so, and the admin turns it on and creates initial access tokens again
 * (Keycloak does not export them).
 */
export function keycloakRegistrationPolicy(
  data: KeycloakRealmExport,
): KeycloakRegistrationPolicy {
  const policies = data.components?.[KEYCLOAK_REGISTRATION_POLICY] ?? [];
  if (policies.length === 0) return { settings: {} };
  const hosts = new Set<string>();
  const scopes = new Set<string>();
  const dropped: string[] = [];
  for (const policy of policies) {
    const config = policy.config ?? {};
    if (
      policy.providerId === 'trusted-hosts' &&
      policy.subType !== 'authenticated'
    ) {
      for (const host of config['trusted-hosts'] ?? []) {
        if (isValidRedirectHostPattern(host)) hosts.add(host.toLowerCase());
        else dropped.push(host);
      }
    }
    if (policy.providerId === 'allowed-client-templates') {
      for (const scope of config['allowed-client-scopes'] ?? []) {
        if (isValidClientScopeName(scope)) scopes.add(scope);
        else dropped.push(scope);
      }
    }
  }
  return {
    settings: {
      ...(hosts.size > 0
        ? { clientRegistrationRedirectHosts: [...hosts] }
        : {}),
      ...(scopes.size > 0 ? { clientRegistrationScopes: [...scopes] } : {}),
    },
    warning:
      'The realm’s client registration policies were imported as its dynamic client registration policy ' +
      `(trusted hosts: ${hosts.size}, allowed client scopes: ${scopes.size}` +
      (dropped.length ? `; left out: ${dropped.join(', ')}` : '') +
      '). Dynamic client registration stays off until you turn it on (clientRegistrationEnabled), and initial access tokens are not exported by Keycloak: create new ones.',
  };
}

/**
 * Keycloak's standard token exchange (`standard.token.exchange.enabled`)
 * becomes the token exchange grant. Keycloak decides the audiences from the
 * client's scopes; Idenplane needs them listed, so the client can exchange
 * nothing until an admin sets its `tokenExchangeAudiences`.
 */
export function keycloakTokenExchange(client: KeycloakClient): {
  grantType?: string;
  warning?: string;
} {
  if (client.attributes?.['standard.token.exchange.enabled'] !== 'true') {
    return {};
  }
  if (client.publicClient) {
    return {
      warning: `Client '${client.clientId}' has token exchange on, but it is a public client; Idenplane lets only confidential clients exchange tokens, so it was left off.`,
    };
  }
  return {
    grantType: TOKEN_EXCHANGE_GRANT_TYPE,
    warning: `Client '${client.clientId}' can exchange tokens in Keycloak. It has the token exchange grant, but may exchange for no audience until you list them in its tokenExchangeAudiences.`,
  };
}

/**
 * A Keycloak client's "Home URL" (`baseUrl`, resolved against its
 * `rootUrl` when relative), as the client's `baseUrl`. Null when it has
 * none, or when it is not an absolute http(s) URL: Keycloak's own clients
 * use placeholders such as `${authBaseUrl}`, which mean nothing here.
 */
export function keycloakHomeUrl(
  client: Pick<KeycloakClient, 'baseUrl' | 'rootUrl'>,
): string | null {
  const base = client.baseUrl?.trim();
  if (!base) return null;
  let resolved: string;
  try {
    const root = client.rootUrl?.trim();
    resolved = root ? new URL(base, root).toString() : new URL(base).toString();
  } catch {
    return null;
  }
  return isClientBaseUrl(resolved) ? resolved : null;
}
