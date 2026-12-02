import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import type { ProxyApplication, Realm, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { matchesReturnUrl } from '../common/redirect-uri.utils.js';
import { UsageActivityRecorder } from '../usage/usage-activity.recorder.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { loadUserGrants, type UserGrants } from '../auth/user-grants.js';

/**
 * Cookie carrying the proxy session. Deliberately NOT `IDENPLANE_SESSION`:
 * that cookie is pinned to `path=/realms/<realm>` with `SameSite=Strict` and is
 * read by OAuth, SAML, MFA, step-up, WebAuthn and the account console. A
 * forward-auth cookie has to reach a different host on a shared parent domain,
 * so it needs `Domain=.example.com`, `path=/` and `SameSite=Lax` — widening the
 * SSO cookie to match would loosen every one of those flows at once.
 */
export const PROXY_SESSION_COOKIE = 'IDENPLANE_PROXY_SESSION';

/**
 * PKCE verifier for one in-flight sign-in, set by `start` and read by
 * `callback`. Path-scoped to the callback and short-lived. It is what binds
 * the handshake to the browser that began it: `state` and `code` travel
 * together in one URL, so a link carrying both (stolen, or crafted by an
 * attacker for their own account) is useless in any other browser.
 */
export const PROXY_PKCE_COOKIE = 'IDENPLANE_PROXY_PKCE';

/**
 * On a 401 from `verify`, the absolute URL that starts sign-in for the
 * request being checked, with the original URL already encoded into it.
 * nginx `auth_request` can only act on 2xx/401/403, so its config reads this
 * header and redirects to it; building the URL here avoids nginx having to
 * URL-encode the original request itself.
 */
export const PROXY_LOGIN_HEADER = 'X-Idenplane-Login';

/** How long a `start` handshake may sit unfinished before its state expires. */
export const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Opaque, tamper-proof handshake state. Encrypted with AES-256-GCM by
 * CryptoService, so a forged or edited state fails the auth tag rather than
 * being trusted — which is why this needs no table of its own.
 */
interface ProxyAuthState {
  /** ProxyApplication.id the handshake belongs to. */
  a: string;
  /** Already-allowlisted URL to return the browser to. */
  r: string;
  /** Expiry, epoch ms. */
  e: number;
}

/**
 * An application together with the OAuth client it authenticates through.
 * Carried around as one object because every caller that needs the
 * application also needs the client — fetching them separately meant two
 * extra queries on the login path for data already in hand.
 */
export type ProxyApplicationWithClient = ProxyApplication & {
  client: { clientId: string };
};

export interface ProxyIdentityHeaders {
  [header: string]: string;
}

/** How deep a group's parents are followed, against a cycle written to the database. */
const MAX_GROUP_DEPTH = 32;

/**
 * Whether the user's roles include one of `allowed`: a realm role by name, or
 * a client role as `<clientId>:<role>`. `grants` are the user's effective
 * roles, direct and through groups, as tokens carry them.
 *
 * A client role is matched by checking each of the user's clients as a
 * prefix rather than splitting the entry at a colon, so a client id or role
 * name that itself contains a colon (`urn:app:admin`) still matches.
 */
export function matchesAllowedRoles(
  allowed: readonly string[],
  grants: Pick<UserGrants, 'realmRoles' | 'resourceAccess'>,
): boolean {
  const realmRoles = new Set(grants.realmRoles);
  const clients = Object.entries(grants.resourceAccess);
  return allowed.some(
    (entry) =>
      realmRoles.has(entry) ||
      clients.some(
        ([clientId, { roles }]) =>
          entry.startsWith(`${clientId}:`) &&
          roles.includes(entry.slice(clientId.length + 1)),
      ),
  );
}

/**
 * Whether the user is in one of the `allowed` groups. `chains` holds, for
 * each group the user is directly in, the names from the top-level group down
 * to it. An entry starting with `/` is a path (`/engineering/backend`), any
 * other entry a group name; either way a member of a subgroup is a member of
 * every group above it, as it inherits their roles.
 */
export function matchesAllowedGroups(
  allowed: readonly string[],
  chains: readonly string[][],
): boolean {
  return allowed.some((entry) =>
    chains.some((chain) =>
      entry.startsWith('/')
        ? chain.some((_, i) => `/${chain.slice(0, i + 1).join('/')}` === entry)
        : chain.includes(entry),
    ),
  );
}

@Injectable()
export class ProxyAuthService {
  private readonly logger = new Logger(ProxyAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly usage: UsageActivityRecorder,
    private readonly lookups: CachedLookupsService,
    private readonly customAttributes: CustomAttributesService,
  ) {}

  async findBySlug(
    realm: Realm,
    slug: string,
  ): Promise<ProxyApplicationWithClient | null> {
    return this.prisma.proxyApplication.findUnique({
      where: { realmId_slug: { realmId: realm.id, slug } },
      include: {
        client: { select: { clientId: true } },
      },
    });
  }

  // ─── Original request reconstruction ──────────────────────

  /**
   * Rebuild the URL the browser actually asked for, from the headers the proxy
   * sets when it calls us.
   *
   * Traefik `forwardAuth` and Caddy `forward_auth` both send
   * `X-Forwarded-Proto` / `X-Forwarded-Host` / `X-Forwarded-Uri`. nginx
   * `auth_request` sends nothing by default, so its documented config sets
   * `X-Original-URL` (absolute) instead.
   *
   * These headers are client-controllable if the proxy fails to strip them,
   * and this deliberately does NOT try to detect that. The value is only ever
   * used as a redirect target, and every redirect target goes through
   * {@link resolveReturnUrl}, which rejects anything outside the application's
   * allowlist. A forged host therefore buys an attacker a 400, not a redirect.
   */
  reconstructOriginalUrl(req: Request): string | null {
    const original = this.header(req, 'x-original-url');
    if (original) return original;

    const proto = this.header(req, 'x-forwarded-proto');
    const host = this.header(req, 'x-forwarded-host');
    if (!proto || !host) return null;

    const uri = this.header(req, 'x-forwarded-uri') ?? '/';
    return `${proto}://${host}${uri.startsWith('/') ? uri : `/${uri}`}`;
  }

  /**
   * Validate a candidate return URL against the application's allowlist.
   * Returns the URL when it is allowed, `null` otherwise.
   *
   * A return URL is not an OAuth `redirect_uri`: no code or token is sent to
   * it, the browser just goes back to the page it asked for. So a `/*` entry
   * keeps matching any page below it (`matchesReturnUrl`), while OAuth
   * redirect URIs match exactly since 0.11.0.
   */
  resolveReturnUrl(
    app: ProxyApplication,
    candidate: string | null,
  ): string | null {
    if (!candidate) return null;

    // Reject anything that isn't an absolute http(s) URL before matching, so a
    // pattern ending in `/*` can never be satisfied by `javascript:` or a
    // protocol-relative `//evil.test` value.
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return null;

    return matchesReturnUrl(candidate, app.allowedRedirectUris)
      ? candidate
      : null;
  }

  /**
   * The callback URL for an application — the value registered on its OAuth
   * client, sent as `redirect_uri` on the authorize hop, and sent again on the
   * token exchange.
   *
   * Built from BASE_URL (the convention already used by auth, broker and
   * admin-auth) rather than from the incoming request. Two reasons, both
   * load-bearing: the token grant compares `redirect_uri` between authorize
   * and exchange, so it has to be byte-identical across two separate requests
   * that may not even carry the same Host; and an admin needs to know the URL
   * up front to register it on the client, which they cannot do if it depends
   * on runtime headers.
   */
  callbackUrl(realmName: string, slug: string): string {
    return `${this.baseUrl()}/realms/${realmName}/proxy/${slug}/callback`;
  }

  /**
   * Where `verify` sends a browser with no session. Absolute, from BASE_URL:
   * the proxy hands this Location to the browser unchanged (or, for a
   * relative one, resolves it against the proxy's internal address for
   * Idenplane, which the browser cannot reach). The original URL rides
   * along as `rd`; `start` checks it against the allowlist.
   */
  startUrl(realmName: string, slug: string, original: string | null): string {
    const url = `${this.baseUrl()}/realms/${realmName}/proxy/${slug}/start`;
    return original ? `${url}?rd=${encodeURIComponent(original)}` : url;
  }

  /** The realm's OIDC authorization endpoint, as discovery advertises it. */
  authorizeUrl(realmName: string, params: URLSearchParams): string {
    return `${this.baseUrl()}/realms/${realmName}/protocol/openid-connect/auth?${params.toString()}`;
  }

  /** Path the PKCE cookie is scoped to: the callback's, as the browser sees it. */
  callbackPath(realmName: string, slug: string): string {
    return new URL(this.callbackUrl(realmName, slug)).pathname;
  }

  /** A fresh S256 PKCE pair (RFC 7636). */
  newPkce(): { verifier: string; challenge: string } {
    const verifier = Buffer.from(
      this.crypto.generateSecret(32),
      'hex',
    ).toString('base64url');
    const challenge = Buffer.from(this.crypto.sha256(verifier), 'hex').toString(
      'base64url',
    );
    return { verifier, challenge };
  }

  private baseUrl(): string {
    let baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
    return baseUrl;
  }

  /**
   * Where to send the browser after signing out of a proxied application.
   *
   * Derived entirely from the application's own configuration — deliberately
   * NOT from a `rd` query parameter. Preserving a deep link across a logout is
   * worth almost nothing, while an endpoint that 302s to a URL from the query
   * string is an open-redirect shape that a reviewer has to re-audit every time
   * the allowlist changes. `callback` genuinely needs its return URL, and pays
   * for it with the encrypted state; sign-out does not, so it does not.
   *
   * Prefers a concrete allowed URI, mirroring how magic-link picks one; falls
   * back to stripping a trailing wildcard, then to the account console.
   */
  signOutDestination(realm: Realm, app: ProxyApplication): string {
    const concrete = app.allowedRedirectUris.find((u) => !u.endsWith('/*'));
    if (concrete) return concrete;

    const wildcard = app.allowedRedirectUris[0];
    if (wildcard?.endsWith('/*')) return wildcard.slice(0, -1);

    return `/realms/${realm.name}/account`;
  }

  // ─── Handshake state ──────────────────────────────────────

  encodeState(app: ProxyApplication, returnUrl: string): string {
    const state: ProxyAuthState = {
      a: app.id,
      r: returnUrl,
      e: Date.now() + STATE_TTL_MS,
    };
    return this.crypto.encrypt(JSON.stringify(state));
  }

  /**
   * Decode a state produced by {@link encodeState}, rejecting anything that
   * fails the GCM auth tag, has expired, or belongs to a different application.
   * The return URL is re-checked against the allowlist on the way out: the
   * allowlist may have been tightened while the handshake was in flight.
   */
  decodeState(app: ProxyApplication, raw: string | undefined): string | null {
    if (!raw) return null;

    let state: ProxyAuthState;
    try {
      state = JSON.parse(this.crypto.decrypt(raw)) as ProxyAuthState;
    } catch {
      return null;
    }

    if (state.a !== app.id) return null;
    if (typeof state.e !== 'number' || state.e < Date.now()) return null;

    return this.resolveReturnUrl(app, state.r);
  }

  // ─── Session lifecycle ────────────────────────────────────

  /**
   * Issue a proxy session and return the raw cookie value. Only the SHA-256 of
   * the token is persisted, mirroring how LoginSession stores its own.
   */
  async createSession(
    app: ProxyApplication,
    user: User,
    ip?: string,
    userAgent?: string,
  ): Promise<string> {
    const token = this.crypto.generateSecret(32);

    await this.prisma.proxySession.create({
      data: {
        proxyApplicationId: app.id,
        userId: user.id,
        tokenHash: this.crypto.sha256(token),
        ipAddress: ip,
        userAgent,
        expiresAt: new Date(Date.now() + app.cookieTtl * 1000),
      },
    });

    return token;
  }

  /**
   * Resolve a cookie value to its user, or `null` when the session is unknown,
   * expired, belongs to a different application, or the user has since been
   * disabled.
   *
   * The application check is what stops a session minted for one proxied app
   * from authenticating a request to another.
   */
  async validateSession(
    app: ProxyApplication,
    token: string | undefined,
  ): Promise<User | null> {
    if (!token) return null;

    const session = await this.prisma.proxySession.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
      include: { user: true },
    });

    if (!session) return null;
    if (session.proxyApplicationId !== app.id) return null;
    if (session.expiresAt < new Date()) return null;
    if (!session.user.enabled) return null;

    // A proxy session can outlive the month it was created in: using the
    // application counts the user as active this month, like a refresh.
    // Answered from memory after the first write of the month.
    await this.usage.record(session.user.realmId, session.user.id);

    return session.user;
  }

  async revokeSession(token: string | undefined): Promise<void> {
    if (!token) return;

    await this.prisma.proxySession
      .delete({ where: { tokenHash: this.crypto.sha256(token) } })
      .catch(() => {
        // Already gone or expired — signing out is idempotent.
      });
  }

  /**
   * Drop expired proxy sessions.
   *
   * The hourly SessionsCleanupService sweeps proxy_sessions directly, alongside
   * every other expiring table; this exists for an admin-triggered sweep and
   * for tests. Kept here rather than duplicating the predicate at a call site.
   */
  async deleteExpiredSessions(): Promise<number> {
    const { count } = await this.prisma.proxySession.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    return count;
  }

  // ─── Access rules ─────────────────────────────────────────

  /**
   * Whether `user` may use `app`: always, when the application names no
   * roles and no groups; otherwise when the user has one of its roles or is
   * in one of its groups.
   *
   * Roles come from the same cached effective-role lookup tokens and
   * userinfo use (`loadUserGrants`), so group-inherited roles count and a
   * change to a user's roles or groups applies on the next request, not
   * only at the next sign-in.
   */
  async hasAccess(app: ProxyApplication, user: User): Promise<boolean> {
    const { allowedRoles, allowedGroups } = app;
    if (allowedRoles.length === 0 && allowedGroups.length === 0) return true;

    if (allowedRoles.length > 0) {
      const grants = await this.lookups.userGrants(user.id, () =>
        loadUserGrants(this.prisma, this.customAttributes, user.id),
      );
      if (matchesAllowedRoles(allowedRoles, grants)) return true;
    }

    if (allowedGroups.length > 0) {
      const chains = await this.groupChains(user);
      if (matchesAllowedGroups(allowedGroups, chains)) return true;
    }

    return false;
  }

  /** For each group the user is directly in, its names from the top down. */
  private async groupChains(user: User): Promise<string[][]> {
    const memberships = await this.prisma.userGroup.findMany({
      where: { userId: user.id, group: { realmId: user.realmId } },
      select: { group: { select: { name: true, parentId: true } } },
    });

    const parents = new Map<
      string,
      { name: string; parentId: string | null } | null
    >();
    const chains: string[][] = [];
    for (const { group } of memberships) {
      const chain = [group.name];
      let next = group.parentId;
      for (let depth = 0; next && depth < MAX_GROUP_DEPTH; depth++) {
        let parent = parents.get(next);
        if (parent === undefined) {
          parent = await this.prisma.group.findUnique({
            where: { id: next },
            select: { name: true, parentId: true },
          });
          parents.set(next, parent);
        }
        if (!parent) break;
        chain.unshift(parent.name);
        next = parent.parentId;
      }
      chains.push(chain);
    }
    return chains;
  }

  /**
   * Where `verify` sends a signed-in browser that the application's access
   * rules refuse: a page on Idenplane's own origin, so it is styled and in
   * the user's language whatever host the proxy serves it on.
   */
  forbiddenUrl(realmName: string, slug: string): string {
    return `${this.baseUrl()}/realms/${realmName}/proxy/${slug}/forbidden`;
  }

  // ─── Identity headers ─────────────────────────────────────

  /**
   * Build the headers handed to the upstream application on a successful
   * verify.
   *
   * Every configured header is emitted on every 200, even when the underlying
   * value is empty. Omitting one would let a value the proxy copied from an
   * earlier request — or one the client sent itself, on a misconfigured proxy —
   * survive into the upstream. An explicit empty header overwrites it.
   */
  async buildIdentityHeaders(
    app: ProxyApplication,
    user: User,
  ): Promise<ProxyIdentityHeaders> {
    const groups = await this.prisma.userGroup.findMany({
      where: { userId: user.id },
      select: { group: { select: { name: true } } },
    });

    return {
      [app.userHeader]: this.sanitize(user.username),
      [app.emailHeader]: this.sanitize(user.email ?? ''),
      [app.nameHeader]: this.sanitize(
        [user.firstName, user.lastName].filter(Boolean).join(' ') ||
          user.username,
      ),
      [app.groupsHeader]: this.sanitize(
        groups.map((g) => g.group.name).join(','),
      ),
    };
  }

  /**
   * Strip anything that could break out of a header value.
   *
   * These values originate in user-editable profile fields, so a username
   * containing CR/LF would otherwise let a user inject arbitrary headers into
   * the request the proxy forwards upstream — response splitting, one hop
   * removed. Node rejects some of this at `setHeader`, but a 500 on every
   * request for that user is its own outage, so the value is cleaned here and
   * the request still succeeds.
   */
  private sanitize(value: string): string {
    // Written as an explicit scan rather than a regex so the range being
    // stripped is legible: C0 (which is where CR and LF, the actual injection
    // vector, live), DEL, and C1. Ordinary spaces are legal in a header value
    // and must survive, or every "John Doe" reaches the upstream as "JohnDoe".
    let out = '';
    for (const ch of value) {
      const code = ch.codePointAt(0) ?? 0;
      const isC0OrDel = code < 0x20 || code === 0x7f;
      const isC1 = code >= 0x80 && code <= 0x9f;
      if (isC0OrDel || isC1) continue;
      out += ch;
    }
    return out.trim();
  }

  private header(req: Request, name: string): string | null {
    const raw = req.headers[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return value && value.length > 0 ? value : null;
  }
}
