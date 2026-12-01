import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { EmailService } from '../email/email.service.js';
import { RateLimitService } from '../rate-limit/rate-limit.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { matchesRedirectUri } from '../common/redirect-uri.utils.js';
import type { RateLimitResult } from '../rate-limit/rate-limit.dto.js';
import { MagicLinkStatus } from '@prisma/client';
import type { Realm, User } from '@prisma/client';
import { timingSafeEqual } from 'node:crypto';
import { serverText } from '../theme/server-messages.js';

/**
 * A sign-in link sent by a `magic_link` flow step. It lives in the login
 * transaction's server-side state; the browser never sees the hash.
 */
export interface FlowMagicLink {
  /** The `magic_link_requests` row (status, audit, per-address limit). */
  requestId: string;
  /** Keyed hash of the link's token (never the token itself). */
  tokenHash: string;
  /** The account the link was sent to. */
  userId: string;
  /** ISO time after which the link no longer works. */
  expiresAt: string;
}

/** A refused flow-link send. `message` is safe to show to the user. */
export class FlowMagicLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FlowMagicLinkError';
  }
}

/**
 * HMAC purpose of a flow link's token hash. Deliberately not the SHA-256
 * the standalone `/magic-link/verify` looks up, so a link sent for a login
 * transaction can only ever resume that transaction.
 */
const HMAC_FLOW_LINK = 'flow-magic-link';
/** What `POST /magic-link/request` answers whenever no error occurred. */
export const MAGIC_LINK_SENT_MESSAGE =
  'If an account exists with this email, a magic link has been sent';

export interface MagicLinkRequestResult {
  success: boolean;
  message: string;
  rateLimit?: RateLimitResult;
}

export interface MagicLinkValidateResult {
  valid: boolean;
  error?: string;
  userId?: string;
  email?: string;
  realmId?: string;
}

@Injectable()
export class MagicLinkService {
  private readonly logger = new Logger(MagicLinkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly rateLimit: RateLimitService,
    private readonly emailService: EmailService,
    private readonly themeEmail: ThemeEmailService,
  ) {}

  /**
   * Request a magic link to be sent to the specified email.
   * Generates a token, stores it hashed, and sends the email.
   * Never throws — returns a result object to prevent information leakage.
   */
  async requestMagicLink(
    email: string,
    realmId: string,
    clientId: string,
    ipAddress?: string,
    userAgent?: string,
    magicLinkUrl?: string,
  ): Promise<MagicLinkRequestResult> {
    const realm = await this.prisma.realm.findUnique({
      where: { id: realmId },
      select: {
        id: true,
        name: true,
        magicLinkEnabled: true,
        magicLinkExpirySeconds: true,
        magicLinkRateLimitPerEmail: true,
        magicLinkRateLimitWindowSeconds: true,
      },
    });

    if (!realm) {
      return { success: false, message: 'Realm not found' };
    }

    if (!realm.magicLinkEnabled) {
      return {
        success: false,
        message: 'Magic link authentication is not enabled for this realm',
      };
    }

    // Validate the callback URL against the client's registered redirect URIs.
    // Without this, the @Public() endpoint would let any caller mail a victim
    // a real Idenplane-themed magic-link pointing at an attacker host and
    // exfiltrate the live token — the same risk OAuth solves for redirect_uri.
    const client = await this.prisma.client.findFirst({
      where: { realmId, clientId },
      select: {
        id: true,
        redirectUris: true,
        allowInsecureWildcardRedirectUris: true,
      },
    });

    if (!client) {
      return { success: false, message: 'Invalid client' };
    }

    let resolvedCallback: string;
    if (magicLinkUrl) {
      if (
        !matchesRedirectUri(magicLinkUrl, client.redirectUris, {
          allowWildcard: client.allowInsecureWildcardRedirectUris,
        })
      ) {
        this.logger.warn(
          `magicLinkUrl "${magicLinkUrl}" not allowlisted for client "${clientId}" in realm "${realm.name}"`,
        );
        return { success: false, message: 'Invalid magic link URL' };
      }
      resolvedCallback = magicLinkUrl;
    } else {
      const fallback = client.redirectUris.find((u) => !u.endsWith('/*'));
      if (!fallback) {
        return {
          success: false,
          message:
            'Client has no usable redirect URI for the magic link callback',
        };
      }
      resolvedCallback = fallback;
    }

    if (ipAddress) {
      const ipRateLimit = await this.rateLimit.checkIpLimit(ipAddress, realmId);
      if (!ipRateLimit.allowed) {
        return {
          success: false,
          message: serverText('msgTooManyRequests'),
          rateLimit: ipRateLimit,
        };
      }
    }

    const normalizedEmail = email.toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: { realmId, email: normalizedEmail },
      select: { id: true, email: true, enabled: true },
    });

    // An unknown address, a disabled account and an address that reached
    // its limit all get the same answer, so the answer tells nothing about
    // which addresses have an account.
    const notSent: MagicLinkRequestResult = {
      success: true,
      message: MAGIC_LINK_SENT_MESSAGE,
    };
    if (!user) {
      this.logger.log(
        `Magic link requested for an unknown address in realm ${realm.name}`,
      );
      return notSent;
    }

    if (!user.enabled) {
      this.logger.log(
        `Magic link not sent to disabled user ${user.id} in realm ${realm.name}`,
      );
      return notSent;
    }

    if (await this.emailLimitReached(realm, normalizedEmail)) {
      this.logger.warn(
        `Magic link limit reached for user ${user.id} in realm ${realm.name}`,
      );
      return notSent;
    }

    await this.cancelPendingRequests(user.id, realmId);

    const rawToken = this.crypto.generateSecret(32);
    const tokenHash = this.crypto.sha256(rawToken);

    const expiresAt = new Date(
      Date.now() + (realm.magicLinkExpirySeconds ?? 600) * 1000,
    );

    await this.prisma.magicLinkRequest.create({
      data: {
        realmId,
        userId: user.id,
        email: normalizedEmail,
        tokenHash,
        expiresAt,
        ipAddress,
        userAgent,
      },
    });

    const magicLinkFullUrl = this.appendToken(resolvedCallback, rawToken);

    const fullRealm = await this.prisma.realm.findUnique({
      where: { id: realmId },
    });
    if (!fullRealm) {
      return { success: false, message: 'Realm not found' };
    }

    const { subject, html } = await this.renderLinkEmail(
      fullRealm,
      user.id,
      normalizedEmail,
      magicLinkFullUrl,
    );
    await this.emailService.sendEmail(
      realm.name,
      normalizedEmail,
      subject,
      html,
    );

    this.logger.log(
      `Magic link sent to user ${user.id} in realm ${realm.name}`,
    );

    return { success: true, message: MAGIC_LINK_SENT_MESSAGE };
  }

  /**
   * Validate a magic link token and mark it as completed.
   * Never throws — returns a result object.
   */
  async validateMagicLink(
    rawToken: string,
    realmName?: string,
  ): Promise<MagicLinkValidateResult> {
    const tokenHash = this.crypto.sha256(rawToken);

    const request = await this.prisma.magicLinkRequest.findUnique({
      where: { tokenHash },
      include: {
        realm: { select: { id: true, name: true, magicLinkEnabled: true } },
        user: { select: { id: true, email: true, enabled: true } },
      },
    });

    if (!request) {
      return { valid: false, error: 'Invalid or expired token' };
    }

    if (!request.realm.magicLinkEnabled) {
      return {
        valid: false,
        error: 'Magic link authentication is not enabled',
      };
    }

    if (realmName && request.realm.name !== realmName) {
      return { valid: false, error: 'Invalid realm' };
    }

    if (!request.user.enabled) {
      return { valid: false, error: 'User account is disabled' };
    }

    if (request.status === MagicLinkStatus.COMPLETED) {
      return { valid: false, error: 'This link has already been used' };
    }

    if (request.status === MagicLinkStatus.CANCELLED) {
      return { valid: false, error: 'This link has been cancelled' };
    }

    if (request.expiresAt < new Date()) {
      if (request.status === MagicLinkStatus.PENDING) {
        await this.prisma.magicLinkRequest.update({
          where: { id: request.id },
          data: { status: MagicLinkStatus.EXPIRED },
        });
      }
      return { valid: false, error: 'This link has expired' };
    }

    if (request.status !== MagicLinkStatus.PENDING) {
      return { valid: false, error: 'Invalid or expired token' };
    }

    await this.prisma.magicLinkRequest.update({
      where: { id: request.id },
      data: { status: MagicLinkStatus.COMPLETED, completedAt: new Date() },
    });

    this.logger.log(`Magic link validated for user ${request.userId}`);

    return {
      valid: true,
      userId: request.user.id,
      email: request.user.email ?? undefined,
      realmId: request.realm.id,
    };
  }

  /**
   * Cancel all pending magic link requests for a user in a realm.
   */
  async cancelPendingRequests(
    userId: string,
    realmId: string,
  ): Promise<number> {
    const result = await this.prisma.magicLinkRequest.updateMany({
      where: { userId, realmId, status: MagicLinkStatus.PENDING },
      data: { status: MagicLinkStatus.CANCELLED },
    });
    return result?.count ?? 0;
  }

  /**
   * Mark expired pending magic link requests as EXPIRED.
   * Should be run periodically via a scheduler.
   */
  async cleanupExpiredRequests(): Promise<number> {
    const result = await this.prisma.magicLinkRequest.updateMany({
      where: {
        status: MagicLinkStatus.PENDING,
        expiresAt: { lt: new Date() },
      },
      data: {
        status: MagicLinkStatus.EXPIRED,
      },
    });
    return result.count;
  }

  // ── Links of a login transaction (the magic_link flow step) ──

  /**
   * Sends a sign-in link for login transaction `txnId`, to `target`: the
   * account already identified, or the one account whose (verified) address
   * is `email`. Returns null, without telling the caller why, when no link
   * was sent: no such account, an unverified address, a disabled account or
   * the per-address limit. The page says the same thing either way.
   *
   * The link points at this server's `/login/magic-link`, never at a client
   * URL, and works only in the browser holding that transaction.
   *
   * @throws FlowMagicLinkError when this IP address is rate-limited.
   */
  async sendFlowLink(params: {
    realm: Realm;
    target: { user: User } | { email: string };
    expirySeconds: number;
    ipAddress?: string;
    userAgent?: string;
    now?: Date;
  }): Promise<FlowMagicLink | null> {
    const { realm } = params;
    const now = params.now ?? new Date();
    if (params.ipAddress) {
      const ipLimit = await this.rateLimit.checkIpLimit(
        params.ipAddress,
        realm.id,
      );
      if (!ipLimit.allowed) {
        throw new FlowMagicLinkError(serverText('msgTooManyRequests'));
      }
    }

    const user =
      'user' in params.target
        ? params.target.user
        : await this.findByEmail(realm.id, params.target.email);
    if (!user || !user.enabled || !user.email || !user.emailVerified) {
      return null;
    }
    const email = user.email.toLowerCase();

    if (await this.emailLimitReached(realm, email, now)) {
      this.logger.warn(
        `Sign-in link limit reached for user ${user.id} in realm ${realm.name}`,
      );
      return null;
    }

    const rawToken = this.crypto.generateSecret(32);
    const tokenHash = this.crypto.hmac(HMAC_FLOW_LINK, rawToken);
    const expiresAt = new Date(now.getTime() + params.expirySeconds * 1000);
    const row = await this.prisma.magicLinkRequest.create({
      data: {
        realmId: realm.id,
        userId: user.id,
        email,
        tokenHash,
        expiresAt,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
    });

    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    const url = `${baseUrl}/realms/${encodeURIComponent(realm.name)}/login/magic-link?token=${rawToken}`;
    const { subject, html } = await this.renderLinkEmail(
      realm,
      user.id,
      user.email,
      url,
    );
    await this.emailService.sendEmail(realm.name, user.email, subject, html);
    this.logger.log(`Sign-in link sent to user ${user.id} (flow step)`);

    return {
      requestId: row.id,
      tokenHash,
      userId: user.id,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** Whether `rawToken` is the token of `link` (constant time) and unexpired. */
  matchesFlowLink(
    rawToken: string | undefined,
    link: FlowMagicLink | null | undefined,
    now = new Date(),
  ): boolean {
    if (!rawToken || !link) return false;
    const expected = Buffer.from(link.tokenHash, 'hex');
    const actual = Buffer.from(
      this.crypto.hmac(HMAC_FLOW_LINK, rawToken),
      'hex',
    );
    return (
      expected.length === actual.length &&
      timingSafeEqual(expected, actual) &&
      new Date(link.expiresAt).getTime() > now.getTime()
    );
  }

  /**
   * Marks a flow link used. Single use: true only for the one request that
   * moved it from pending to completed before it expired.
   */
  async completeFlowLink(
    requestId: string,
    now = new Date(),
  ): Promise<boolean> {
    const { count } = await this.prisma.magicLinkRequest.updateMany({
      where: {
        id: requestId,
        status: MagicLinkStatus.PENDING,
        expiresAt: { gt: now },
      },
      data: { status: MagicLinkStatus.COMPLETED, completedAt: now },
    });
    return count === 1;
  }

  /** Cancels a flow link that a newer one replaces. */
  async cancelFlowLink(requestId: string): Promise<void> {
    await this.prisma.magicLinkRequest.updateMany({
      where: { id: requestId, status: MagicLinkStatus.PENDING },
      data: { status: MagicLinkStatus.CANCELLED },
    });
  }

  /** The one account of the realm with this address (any letter case). */
  private async findByEmail(realmId: string, email: string) {
    const address = (email ?? '').trim();
    if (!address || address.length > 320) return null;
    const users = await this.prisma.user.findMany({
      where: { realmId, email: { equals: address, mode: 'insensitive' } },
      take: 2,
    });
    return users.length === 1 ? users[0] : null;
  }

  /**
   * Whether `email` (lower case) was sent `magicLinkRateLimitPerEmail`
   * links or codes within the last `magicLinkRateLimitWindowSeconds`:
   * every sign-in email (the API, flow steps and the hosted page) is a
   * `magic_link_requests` row and counts towards it.
   */
  async emailLimitReached(
    realm: Pick<
      Realm,
      'id' | 'magicLinkRateLimitPerEmail' | 'magicLinkRateLimitWindowSeconds'
    >,
    email: string,
    now = new Date(),
  ): Promise<boolean> {
    const windowSeconds = realm.magicLinkRateLimitWindowSeconds ?? 900;
    const recent = await this.prisma.magicLinkRequest.count({
      where: {
        realmId: realm.id,
        email,
        createdAt: { gte: new Date(now.getTime() - windowSeconds * 1000) },
      },
    });
    return recent >= (realm.magicLinkRateLimitPerEmail ?? 5);
  }

  /**
   * The sign-in link email for `url`, in the user's language: the email
   * theme's `magic-link` template and `magicLinkSubject`, or the realm's
   * own `magicLinkEmailTemplate` and `magicLinkEmailSubject` where set.
   */
  async renderLinkEmail(
    realm: Realm,
    userId: string,
    email: string,
    url: string,
  ): Promise<{ subject: string; html: string }> {
    const locale = await this.themeEmail.localeFor(realm, { userId });
    const data = { magicLinkUrl: url, link: url, email };
    const template = realm.magicLinkEmailTemplate?.trim();
    const html = template
      ? this.themeEmail.renderEmailSource(realm, template, data, locale)
      : this.themeEmail.renderEmail(realm, 'magic-link', data, locale);
    const subject =
      realm.magicLinkEmailSubject?.trim() ||
      this.themeEmail.getSubject(realm, 'magicLinkSubject', locale);
    return { subject, html };
  }

  // ── Private helpers ─────────────────────────────────────

  private appendToken(callback: string, rawToken: string): string {
    const separator = callback.includes('?') ? '&' : '?';
    return `${callback}${separator}token=${rawToken}`;
  }
}
