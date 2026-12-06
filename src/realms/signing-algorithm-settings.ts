import type { Prisma } from '@prisma/client';
import {
  DEFAULT_SIGNING_ALGORITHM,
  isSigningAlgorithm,
  SIGNING_ALGORITHMS,
} from '../crypto/signing-algorithms.js';

type Db = Pick<Prisma.TransactionClient, 'realmSigningKey'>;

/**
 * What is wrong with choosing `value` as the algorithm of a setting
 * (`defaultSigningAlg`, `idTokenSignedResponseAlg`,
 * `accessTokenSignedResponseAlg`), or null if nothing is: it must be an
 * algorithm Idenplane signs with, and the realm must have an active key of
 * it, so no token is ever signed with an algorithm nobody asked for. `null`
 * (the realm's default, for a client) is always fine.
 */
export async function signingAlgorithmProblem(
  db: Db,
  realmId: string,
  field: string,
  value: unknown,
): Promise<string | null> {
  if (value === null || value === undefined) return null;
  if (!isSigningAlgorithm(value)) {
    return `${field} must be one of ${SIGNING_ALGORITHMS.join(', ')}`;
  }
  // Every realm keeps an RS256 key: it is created with one, SAML signs
  // with it, and its current RS256 key can never be retired.
  if (value === DEFAULT_SIGNING_ALGORITHM) return null;
  const keys = await db.realmSigningKey.count({
    where: { realmId, algorithm: value, active: true },
  });
  if (keys === 0) {
    return `${field} is ${value}, but the realm has no active ${value} signing key. Add one first (POST /admin/realms/{realm}/keys/rotate with algorithm ${value}).`;
  }
  return null;
}
