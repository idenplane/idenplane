import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { createConcurrencyLimiter } from '../common/utils/concurrency-limiter.util.js';
import { postBackchannelLogout } from '../common/security/safe-http-client.js';
import { SigningKeyUnavailableError } from '../auth/signing-key-unavailable.error.js';
import type { Realm, RealmSigningKey } from '@prisma/client';

type LogoutSigningKey = Pick<
  RealmSigningKey,
  'privateKey' | 'kid' | 'algorithm'
>;

/** The `events` member of a logout token (Back-Channel Logout 1.0 §2.4). */
export const BACKCHANNEL_LOGOUT_EVENT =
  'http://schemas.openid.net/event/backchannel-logout';

/** The explicit JWT type of a logout token (Back-Channel Logout 1.0 §2.4). */
export const LOGOUT_TOKEN_TYPE = 'logout+jwt';

/** How long a logout token is valid. The RP checks it on receipt. */
const LOGOUT_TOKEN_LIFETIME_SECONDS = 120;

/** How long one POST to an RP may take before it is abandoned. */
const DELIVERY_TIMEOUT_MS = 10_000;

/**
 * At most this many logout tokens are in flight at once, process-wide, so
 * signing a user out of many sessions, or many users at once (a SCIM
 * deactivation run), cannot open an unbounded number of connections.
 */
const MAX_CONCURRENT_DELIVERIES = 8;

/**
 * At most this many logout tokens wait for a slot. Beyond it a delivery is
 * dropped and logged rather than queued, so a burst cannot grow memory
 * without bound while slow RPs time out.
 */
const MAX_PENDING_DELIVERIES = 10_000;

/** A session that has ended, and the clients it was used with. */
export interface EndedSession {
  /** The session id: the `sid` its ID tokens carried. */
  id: string;
  /** Its user: the `sub` its tokens carried. */
  userId: string;
  /** The `client_id`s of the clients that hold tokens of the session. */
  clientIds: readonly (string | null)[];
}

export interface NotifyOptions {
  /**
   * The sessions are every OAuth session their users had (signing a user
   * out everywhere). Only then may a client that does not require `sid` get
   * a single `sub`-only token per user: a token without `sid` tells the RP
   * to end all of that user's sessions (Back-Channel Logout 1.0 §2.4).
   */
  allSessionsOfUser?: boolean;
}

/** Every client of the realm with a back-channel logout URI. */
const ALL = 'all' as const;

/** An ended session with its clients resolved (see `resolveClients`). */
interface ResolvedSession {
  id: string;
  userId: string;
  clientIds: readonly string[] | typeof ALL;
}

interface LogoutTarget {
  clientId: string;
  uri: string;
  sub: string;
  sid?: string;
  /** The client's ID token algorithm (null: the realm's default). */
  alg?: string | null;
}

/**
 * OpenID Connect Back-Channel Logout 1.0, the OP side: tells relying
 * parties that sessions they hold have ended, by POSTing a signed logout
 * token to each client's registered `backchannel_logout_uri`.
 *
 * Every way a session ends calls `notifySessionsEnded` once the session is
 * gone from the database: RP-initiated logout, the admin API (one session or
 * all of a user's), the forced sign-out on a credential change, disabling or
 * deleting a user, SCIM deactivation, the SSO idle timeout, eviction at
 * `maxSessionsPerUser`, refresh token reuse and authorization code replay. See
 * docs/docs/guides/authentication.mdx ("Back-Channel Logout").
 *
 * Delivery is fire-and-forget: it runs after the caller's work has
 * committed, with a timeout and bounded concurrency, and a failure is logged,
 * never thrown. There is no retry: a logout token is valid for two minutes,
 * so a later retry would need a fresh token, and an RP that was unreachable
 * still ends the session when it next checks its tokens (the refresh token
 * and session are already revoked).
 */
@Injectable()
export class BackchannelLogoutService {
  private readonly logger = new Logger(BackchannelLogoutService.name);
  private readonly limit = createConcurrencyLimiter(MAX_CONCURRENT_DELIVERIES);
  private pending = 0;

  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly jwkService: JwkService,
  ) {}

  /**
   * The sessions with these ids, and the clients each was used with. Read
   * it before deleting the sessions: deleting a session deletes its refresh
   * tokens, which are what name its clients.
   */
  async endedSessions(sessionIds: readonly string[]): Promise<EndedSession[]> {
    if (sessionIds.length === 0) return [];
    const sessions = await this.prisma.session.findMany({
      where: { id: { in: [...sessionIds] } },
      select: {
        id: true,
        userId: true,
        refreshTokens: { select: { clientId: true }, distinct: ['clientId'] },
      },
    });
    return sessions.map((s) => ({
      id: s.id,
      userId: s.userId,
      clientIds: s.refreshTokens.map((t) => t.clientId),
    }));
  }

  /**
   * Send logout tokens for sessions that have ended. Call it after the
   * transaction that ended them has committed. Returns at once: the
   * deliveries run in the background and never throw.
   */
  notifySessionsEnded(
    realm: Pick<Realm, 'id' | 'name'>,
    sessions: readonly EndedSession[],
    options: NotifyOptions = {},
  ): void {
    // A session with no refresh token at all (an impersonation session) was
    // never handed to a client: there is no one to tell.
    if (!sessions.some((s) => s.clientIds.length > 0)) return;
    void this.dispatch(realm, sessions, options).catch((err: unknown) => {
      this.logger.warn(
        `Back-channel logout for realm ${realm.name} failed: ${errorMessage(err)}`,
      );
    });
  }

  /**
   * The clients each session was used with. Normally its refresh tokens
   * name them. A session whose refresh tokens record no client (tokens
   * issued before refresh tokens carried one) falls back to the
   * authorization codes it was created from; access tokens are not stored,
   * so they cannot help. When neither names a client, the session goes to
   * every client of the realm that registered a back-channel logout URI, as
   * every logout did before 0.13.0: missing a client that holds the session
   * is worse than telling one that does not, which ignores an unknown `sid`.
   */
  private async resolveClients(
    realm: Pick<Realm, 'id'>,
    sessions: readonly EndedSession[],
  ): Promise<ResolvedSession[]> {
    const unnamed = sessions
      .filter(
        (s) =>
          s.clientIds.length > 0 &&
          !s.clientIds.some((c) => typeof c === 'string'),
      )
      .map((s) => s.id);
    const fromCodes = new Map<string, string[]>();
    if (unnamed.length > 0) {
      const codes = await this.prisma.authorizationCode.findMany({
        where: { sessionId: { in: unnamed }, client: { realmId: realm.id } },
        select: { sessionId: true, client: { select: { clientId: true } } },
      });
      for (const code of codes) {
        if (!code.sessionId) continue;
        const list = fromCodes.get(code.sessionId) ?? [];
        list.push(code.client.clientId);
        fromCodes.set(code.sessionId, list);
      }
    }
    return sessions.map((s) => {
      const named = s.clientIds.filter(
        (c): c is string => typeof c === 'string',
      );
      if (named.length > 0 || s.clientIds.length === 0) {
        return { id: s.id, userId: s.userId, clientIds: named };
      }
      const codes = fromCodes.get(s.id);
      return {
        id: s.id,
        userId: s.userId,
        clientIds: codes && codes.length > 0 ? [...new Set(codes)] : ALL,
      };
    });
  }

  /**
   * Resolves once every logout token for these sessions has been delivered
   * or has failed. Never rejects for a delivery failure.
   */
  async dispatch(
    realm: Pick<Realm, 'id' | 'name'> & { defaultSigningAlg?: string },
    sessions: readonly EndedSession[],
    options: NotifyOptions = {},
  ): Promise<void> {
    const resolved = await this.resolveClients(realm, sessions);
    const clientIds = [
      ...new Set(
        resolved.flatMap((s) => (s.clientIds === ALL ? [] : s.clientIds)),
      ),
    ];
    const anyAll = resolved.some((s) => s.clientIds === ALL);
    if (clientIds.length === 0 && !anyAll) return;

    const clients = await this.prisma.client.findMany({
      where: {
        realmId: realm.id,
        ...(anyAll ? {} : { clientId: { in: clientIds } }),
        backchannelLogoutUri: { not: null },
      },
      select: {
        clientId: true,
        backchannelLogoutUri: true,
        backchannelLogoutSessionRequired: true,
        idTokenSignedResponseAlg: true,
      },
    });
    if (clients.length === 0) return;

    const targets = logoutTargets(
      clients,
      resolved,
      options.allSessionsOfUser === true,
    );
    if (targets.length === 0) return;

    // A logout token is signed like the client's ID tokens (Back-Channel
    // Logout 1.0 §2.4: "the same keys are used to sign ... Logout Tokens as
    // are used for ID Tokens"; §2.6 validates it as an ID token).
    // Never another algorithm than the client's: a client whose algorithm
    // has no key gets no logout token (tokenSigningKey logs it).
    const keys = new Map<string, LogoutSigningKey | null>();
    for (const alg of new Set(targets.map((t) => t.alg ?? null))) {
      keys.set(
        String(alg),
        await this.lookups.tokenSigningKey(realm, alg).catch((err: unknown) => {
          if (err instanceof SigningKeyUnavailableError) return null;
          throw err;
        }),
      );
    }
    const unsigned = targets.filter((t) => !keys.get(String(t.alg ?? null)));
    if (unsigned.length > 0) {
      this.logger.warn(
        `No active signing key in realm ${realm.name} for ${unsigned.map((t) => `${t.clientId} (${t.alg ?? 'realm default'})`).join(', ')}: ${unsigned.length} back-channel logout token(s) not sent`,
      );
    }
    const signable = targets.filter((t) => keys.get(String(t.alg ?? null)));
    if (signable.length === 0) return;

    const issuer = `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/${realm.name}`;

    await Promise.all(
      signable.map((target) => {
        if (this.pending >= MAX_PENDING_DELIVERIES) {
          this.logger.warn(
            `Back-channel logout to ${target.clientId} in realm ${realm.name} dropped: ${MAX_PENDING_DELIVERIES} deliveries already pending`,
          );
          return Promise.resolve();
        }
        this.pending++;
        return this.limit(() =>
          this.deliver(
            realm,
            issuer,
            keys.get(String(target.alg ?? null))!,
            target,
          ),
        ).finally(() => {
          this.pending--;
        });
      }),
    );
  }

  private async deliver(
    realm: Pick<Realm, 'name'>,
    issuer: string,
    signingKey: LogoutSigningKey,
    target: LogoutTarget,
  ): Promise<void> {
    try {
      // §2.4: iss, aud, iat, jti (set by signJwt), events, and sub and/or
      // sid. Never a nonce, so a logout token cannot pass as an ID token.
      const payload: Record<string, unknown> = {
        iss: issuer,
        sub: target.sub,
        aud: target.clientId,
        events: { [BACKCHANNEL_LOGOUT_EVENT]: {} },
        ...(target.sid ? { sid: target.sid } : {}),
      };
      const logoutToken = await this.jwkService.signJwt(
        payload,
        signingKey.privateKey,
        signingKey.kid,
        LOGOUT_TOKEN_LIFETIME_SECONDS,
        LOGOUT_TOKEN_TYPE,
        signingKey.algorithm,
      );

      const response = await postBackchannelLogout(
        target.uri,
        new URLSearchParams({ logout_token: logoutToken }).toString(),
        { timeoutMs: DELIVERY_TIMEOUT_MS },
      );

      if (response.statusCode < 200 || response.statusCode >= 300) {
        this.logger.warn(
          `Back-channel logout to ${target.clientId} in realm ${realm.name} returned ${response.statusCode}`,
        );
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Back-channel logout to ${target.clientId} in realm ${realm.name} failed: ${errorMessage(err)}`,
      );
    }
  }
}

/**
 * One logout token per client and session, carrying `sub` and `sid` (the
 * spec allows both, and `sid` keeps the RP from ending the user's other
 * sessions). The one exception: when every session of the user ended and
 * the client does not require `sid` (`backchannel_logout_session_required`),
 * one `sub`-only token per client and user, which tells the RP to end all of
 * them.
 */
function logoutTargets(
  clients: readonly {
    clientId: string;
    backchannelLogoutUri: string | null;
    backchannelLogoutSessionRequired: boolean;
    idTokenSignedResponseAlg?: string | null;
  }[],
  sessions: readonly ResolvedSession[],
  allSessionsOfUser: boolean,
): LogoutTarget[] {
  const targets: LogoutTarget[] = [];
  for (const client of clients) {
    const uri = client.backchannelLogoutUri;
    if (!uri) continue;
    const used = sessions.filter(
      (s) => s.clientIds === ALL || s.clientIds.includes(client.clientId),
    );
    if (client.backchannelLogoutSessionRequired || !allSessionsOfUser) {
      for (const s of used) {
        targets.push({
          clientId: client.clientId,
          uri,
          sub: s.userId,
          sid: s.id,
          alg: client.idTokenSignedResponseAlg,
        });
      }
    } else {
      for (const sub of new Set(used.map((s) => s.userId))) {
        targets.push({
          clientId: client.clientId,
          uri,
          sub,
          alg: client.idTokenSignedResponseAlg,
        });
      }
    }
  }
  return targets;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
