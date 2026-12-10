import {
  DEFAULT_SIGNING_ALGORITHM,
  isSigningAlgorithm,
  SIGNING_ALGORITHMS,
  sortedAlgorithms,
  type SigningAlgorithm,
} from '../crypto/signing-algorithms.js';
import type { KeycloakClient, KeycloakRealmExport } from './keycloak-types.js';

/** Keycloak's client attributes for the algorithms of its tokens. */
export const KEYCLOAK_ID_TOKEN_ALG = 'id.token.signed.response.alg';
export const KEYCLOAK_ACCESS_TOKEN_ALG = 'access.token.signed.response.alg';

/** One Keycloak algorithm setting, as Idenplane takes it. */
function mapAlgorithm(
  value: unknown,
  where: string,
  fallback: string,
): { alg?: SigningAlgorithm; warning?: string } {
  if (value === undefined || value === null || value === '') return {};
  if (isSigningAlgorithm(value)) return { alg: value };
  const named = typeof value === 'string' ? value : JSON.stringify(value);
  return {
    warning: `${where} signs with ${named}, which Idenplane does not sign with (${SIGNING_ALGORITHMS.join(', ')}): ${fallback} is used instead.`,
  };
}

/**
 * The realm's signing algorithm (`defaultSignatureAlgorithm`) and its
 * clients' (`id.token.signed.response.alg`,
 * `access.token.signed.response.alg`): RS256, ES256, EdDSA and the RSA-PSS algorithms carry over;
 * any other (ES384, HS256, …) is reported and left to the default.
 * `algorithms` are those the imported realm needs keys of: RS256 and every
 * algorithm that carried over.
 */
export function keycloakSigningAlgorithms(data: KeycloakRealmExport): {
  defaultSigningAlg?: SigningAlgorithm;
  algorithms: SigningAlgorithm[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const realm = mapAlgorithm(
    data.defaultSignatureAlgorithm,
    'The realm (defaultSignatureAlgorithm)',
    DEFAULT_SIGNING_ALGORITHM,
  );
  if (realm.warning) warnings.push(realm.warning);
  const used: string[] = [DEFAULT_SIGNING_ALGORITHM];
  if (realm.alg) used.push(realm.alg);
  for (const client of data.clients ?? []) {
    const mapped = keycloakClientSigningAlgorithms(client);
    used.push(
      ...[
        mapped.idTokenSignedResponseAlg,
        mapped.accessTokenSignedResponseAlg,
      ].filter((a): a is SigningAlgorithm => a !== undefined),
    );
  }
  return {
    ...(realm.alg ? { defaultSigningAlg: realm.alg } : {}),
    algorithms: sortedAlgorithms(used),
    warnings,
  };
}

/** A Keycloak client's token algorithms, and warnings for the others. */
export function keycloakClientSigningAlgorithms(client: KeycloakClient): {
  idTokenSignedResponseAlg?: SigningAlgorithm;
  accessTokenSignedResponseAlg?: SigningAlgorithm;
  warnings: string[];
} {
  const attributes = client.attributes ?? {};
  const idToken = mapAlgorithm(
    attributes[KEYCLOAK_ID_TOKEN_ALG],
    `Client '${client.clientId}' (${KEYCLOAK_ID_TOKEN_ALG})`,
    "the realm's default",
  );
  const accessToken = mapAlgorithm(
    attributes[KEYCLOAK_ACCESS_TOKEN_ALG],
    `Client '${client.clientId}' (${KEYCLOAK_ACCESS_TOKEN_ALG})`,
    "the realm's default",
  );
  return {
    ...(idToken.alg ? { idTokenSignedResponseAlg: idToken.alg } : {}),
    ...(accessToken.alg
      ? { accessTokenSignedResponseAlg: accessToken.alg }
      : {}),
    warnings: [idToken.warning, accessToken.warning].filter(
      (w): w is string => w !== undefined,
    ),
  };
}
