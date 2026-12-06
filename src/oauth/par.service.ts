import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { createHash, randomBytes } from 'crypto';
import type { Client, Prisma, Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

/** RFC 9126 §2.2: the URN a pushed request's `request_uri` starts with. */
export const PAR_REQUEST_URI_PREFIX = 'urn:ietf:params:oauth:request_uri:';

/** How long a request_uri is valid by default, in seconds (as in Keycloak). */
export const PAR_DEFAULT_LIFESPAN = 60;
/** The shortest and longest request_uri lifespan a realm may set. */
export const PAR_MIN_LIFESPAN = 10;
export const PAR_MAX_LIFESPAN = 600;

/**
 * How long a used request_uri lets one authorization code be issued for its
 * parameters: the time a sign-in may take (password, second factor,
 * required actions, consent) once the browser reached the authorization
 * endpoint.
 */
const PAR_GRANT_TTL_MS = 30 * 60 * 1000;

const PAR_REQUEST = 'par_request';
const PAR_GRANT = 'par_grant';

/**
 * The authorization request parameters every hosted sign-in path carries
 * back unchanged to where the code is issued. A code for a client that
 * requires PAR is issued only for exactly these values of a pushed request.
 */
interface BoundParams {
  client_id?: unknown;
  redirect_uri?: unknown;
  response_type?: unknown;
  scope?: unknown;
  state?: unknown;
  nonce?: unknown;
  code_challenge?: unknown;
  code_challenge_method?: unknown;
  resource?: unknown;
  /** RFC 9449 §10: the code is bound to this DPoP key. */
  dpop_jkt?: unknown;
}

/** Whether the realm or the client requires pushed authorization requests. */
export function requiresPushedAuthorizationRequests(
  realm: Partial<Pick<Realm, 'requirePushedAuthorizationRequests'>>,
  client: Partial<Pick<Client, 'requirePushedAuthorizationRequests'>>,
): boolean {
  return (
    realm.requirePushedAuthorizationRequests === true ||
    client.requirePushedAuthorizationRequests === true
  );
}

/** The realm's request_uri lifespan in seconds, within the allowed range. */
export function parRequestUriLifespan(
  realm: Partial<Pick<Realm, 'parRequestUriLifespan'>>,
): number {
  const value = realm.parRequestUriLifespan;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return PAR_DEFAULT_LIFESPAN;
  }
  return Math.min(PAR_MAX_LIFESPAN, Math.max(PAR_MIN_LIFESPAN, value));
}

/** A grant row's data: the key of the parameters it lets a code be issued for. */
interface StoredGrant {
  key: string;
}

interface StoredPushedRequest {
  realmId: string;
  clientId: string;
  params: Record<string, string>;
}

/**
 * Pushed authorization requests (RFC 9126). A pushed request is kept in
 * `pending_actions`, the database table the other short-lived sign-in
 * artifacts (consent requests, MFA challenges) use, so every instance of a
 * cluster sees it; only the SHA-256 of its request_uri is stored.
 *
 * Using a request_uri at the authorization endpoint deletes it (single use)
 * and records a grant: the right to issue one authorization code for the
 * pushed parameters. A client that requires PAR gets a code only against
 * such a grant, so a sign-in started without the authorization endpoint
 * (a hand-made login page URL, say) cannot bypass the requirement.
 */
@Injectable()
export class PushedAuthorizationService {
  private readonly logger = new Logger(PushedAuthorizationService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Stores a validated authorization request of `clientId` and returns its
   * request_uri (256 random bits, RFC 9126 §2.2) and lifetime.
   */
  async push(
    realm: Pick<Realm, 'id' | 'parRequestUriLifespan'>,
    clientId: string,
    params: Record<string, string>,
  ): Promise<{ request_uri: string; expires_in: number }> {
    const requestUri =
      PAR_REQUEST_URI_PREFIX + randomBytes(32).toString('base64url');
    const expiresIn = parRequestUriLifespan(realm);
    const data: StoredPushedRequest = { realmId: realm.id, clientId, params };
    await this.prisma.pendingAction.create({
      data: {
        tokenHash: sha256(requestUri),
        type: PAR_REQUEST,
        data: data as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + expiresIn * 1000),
      },
    });
    return { request_uri: requestUri, expires_in: expiresIn };
  }

  /**
   * The parameters pushed under `requestUri`, or `null` when it is unknown,
   * expired, already used, of another realm, or pushed by another client
   * than `clientId` (RFC 9126 §4). Another client's request_uri is left
   * alone; otherwise the request_uri is used up, by exactly one caller.
   */
  async consume(
    realm: Pick<Realm, 'id'>,
    clientId: string,
    requestUri: string,
  ): Promise<Record<string, string> | null> {
    if (!requestUri.startsWith(PAR_REQUEST_URI_PREFIX)) return null;
    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: sha256(requestUri) },
    });
    if (!action || action.type !== PAR_REQUEST) return null;
    const stored = action.data as unknown as StoredPushedRequest;
    if (stored.realmId !== realm.id || stored.clientId !== clientId) {
      return null;
    }
    // Single use: only the caller whose delete removed the row gets it.
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: { id: action.id, expiresAt: { gt: new Date() } },
    });
    if (count !== 1) return null;

    const grant: StoredGrant = { key: grantKey(realm.id, stored.params) };
    await this.prisma.pendingAction.create({
      data: {
        tokenHash: `par_grant${randomBytes(16).toString('hex')}`,
        type: PAR_GRANT,
        data: grant as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + PAR_GRANT_TTL_MS),
      },
    });
    return stored.params;
  }

  /**
   * Whether a used request_uri left a grant for exactly these parameters:
   * the sign-in it started comes back to the authorization endpoint with
   * them (after step-up, a password change, a custom flow).
   */
  async hasGrant(
    realm: Pick<Realm, 'id'>,
    params: BoundParams,
  ): Promise<boolean> {
    return (await this.findGrant(realm, params)) !== null;
  }

  /**
   * Uses up the grant a used request_uri left for exactly these parameters.
   * False when there is none: the request did not come from PAR, or a code
   * was already issued for it.
   */
  async redeemGrant(
    realm: Pick<Realm, 'id'>,
    params: BoundParams,
  ): Promise<boolean> {
    const grant = await this.findGrant(realm, params);
    if (!grant) return false;
    // Single use: only the caller whose delete removed the row issues a code.
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: { id: grant.id, expiresAt: { gt: new Date() } },
    });
    return count === 1;
  }

  /** A live grant for exactly these parameters, if there is one. */
  private findGrant(
    realm: Pick<Realm, 'id'>,
    params: BoundParams,
  ): Promise<{ id: string } | null> {
    return this.prisma.pendingAction.findFirst({
      where: {
        type: PAR_GRANT,
        expiresAt: { gt: new Date() },
        data: { path: ['key'], equals: grantKey(realm.id, params) },
      },
      select: { id: true },
    });
  }

  @Interval(120_000)
  async cleanupExpired(): Promise<void> {
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: {
        type: { in: [PAR_REQUEST, PAR_GRANT] },
        expiresAt: { lt: new Date() },
      },
    });
    if (count > 0) {
      this.logger.debug(`Cleaned up ${count} expired pushed request(s)`);
    }
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** One bound parameter as text: a repeated `resource` space-separated. */
function boundValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).join(' ');
  return typeof value === 'string' ? value : '';
}

/**
 * The grant's key: the realm and the bound parameters as JSON text, kept in
 * the grant row as they are (they are not secrets, so nothing is hashed).
 * Only these named parameters are read, never anything else a form carried.
 */
function grantKey(realmId: string, params: BoundParams): string {
  const values = [
    params.client_id,
    params.redirect_uri,
    params.response_type,
    params.scope,
    params.state,
    params.nonce,
    params.code_challenge,
    params.code_challenge_method,
    params.resource,
    params.dpop_jkt,
  ].map(boundValue);
  return JSON.stringify([realmId, ...values]);
}
