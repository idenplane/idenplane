import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, Realm, User } from '@prisma/client';
import {
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { EmailService } from '../email/email.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { RateLimitService } from '../rate-limit/rate-limit.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { MagicLinkService } from '../magic-link/magic-link.service.js';
import { MagicLinkStatus } from '@prisma/client';
import { findUserByLoginName } from './login-identifier.js';
import { serverText } from '../theme/server-messages.js';

/** `PendingAction.type` of a passwordless sign-in from the hosted page. */
export const PASSWORDLESS_TXN_TYPE = 'passwordless_login';

/**
 * The browser's handle on its passwordless sign-in (path `/realms/<realm>`,
 * HttpOnly, Secure, SameSite=Strict). The code form needs it; a link works
 * without it.
 */
export const PASSWORDLESS_COOKIE = 'IDENPLANE_PASSWORDLESS';

/** Digits of an emailed sign-in code. */
export const PASSWORDLESS_CODE_LENGTH = 6;
/** Guesses allowed against one emailed code (then the sign-in restarts). */
export const PASSWORDLESS_MAX_CODE_ATTEMPTS = 5;
/** Bounds of `magicLinkExpirySeconds` as the hosted page applies it. */
export const PASSWORDLESS_MIN_EXPIRY_SECONDS = 60;
export const PASSWORDLESS_MAX_EXPIRY_SECONDS = 3600;

/**
 * RFC 8176 `amr` of a sign-in by an emailed link or code. RFC 8176 has no
 * value for "proved control of an email address"; `email` is ours, and a
 * second factor adds its own method after it (`['email', 'otp']`).
 */
export const PASSWORDLESS_AMR = ['email'] as const;

/** HMAC purposes; see CryptoService.hmac. */
const HMAC_BROWSER = 'passwordless-browser';
const HMAC_LINK = 'passwordless-link';
const HMAC_CODE = 'passwordless-code';

export type PasswordlessMethod = 'link' | 'code';

/**
 * A passwordless sign-in: what was asked for, by whom (if anyone), and the
 * authorization request it continues. Stored only server-side in
 * `PendingAction.data`; the browser holds an opaque cookie, the email holds
 * the link or the code, and only keyed hashes of those are stored.
 */
export interface PasswordlessTxnData {
  realmId: string;
  method: PasswordlessMethod;
  /**
   * The account the email went to. Null when nothing was sent (no such
   * account, disabled, unverified address, locked, limit reached): the
   * sign-in then looks the same to the browser and can never complete.
   */
  userId: string | null;
  /** The submitted username or email, for events on later requests. */
  username?: string;
  linkHash: string | null;
  codeHash: string | null;
  /** The `magic_link_requests` row (audit, per-address limit). */
  requestId: string | null;
  /** The authorization request (OAuth fields of the login form). */
  oauthParams: Record<string, string>;
  rememberMe: boolean;
}

export interface PasswordlessTxn {
  id: string;
  /** Wrong code guesses so far (`PendingAction.attempts`). */
  attempts: number;
  expiresAt: Date;
  data: PasswordlessTxnData;
}

export type PasswordlessCodeResult =
  | { kind: 'ok'; txn: PasswordlessTxn }
  /** Wrong code; guesses remain. */
  | { kind: 'invalid'; txn: PasswordlessTxn }
  /** No guesses left, or the code expired: the sign-in has ended. */
  | { kind: 'locked' | 'expired'; txn: PasswordlessTxn }
  /** No passwordless code sign-in in this browser. */
  | { kind: 'missing' };

/**
 * Passwordless sign-in on the hosted login page: "Email me a sign-in link"
 * (`magicLinkEnabled`) and "Email me a code" (`emailOtpLoginEnabled`).
 *
 * Asking for one answers the same whether or not an account matches, and
 * sends at most `magicLinkRateLimitPerEmail` emails per address per
 * `magicLinkRateLimitWindowSeconds` (shared with the magic-link API) on top
 * of the per-IP limit. Only an enabled account with a verified address gets
 * an email.
 *
 * A link works once, until `magicLinkExpirySeconds`, in any browser, but
 * only through a POST from the page it opens (so mail scanners and link
 * previews that fetch it change nothing). A code works once, in the browser
 * that asked for it, with five guesses. Either one then goes through the
 * same checks and session pipeline as a password (see LoginController).
 */
@Injectable()
export class PasswordlessLoginService {
  private readonly logger = new Logger(PasswordlessLoginService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly emailService: EmailService,
    private readonly themeEmail: ThemeEmailService,
    private readonly rateLimit: RateLimitService,
    private readonly bruteForce: BruteForceService,
    private readonly magicLinks: MagicLinkService,
  ) {}

  /** Whether the realm offers `method` on its sign-in page. */
  static isEnabled(realm: Realm, method: PasswordlessMethod): boolean {
    return method === 'link'
      ? !!realm.magicLinkEnabled
      : !!realm.emailOtpLoginEnabled;
  }

  /** The methods the sign-in page offers (email delivery must be set up). */
  async offered(realm: Realm): Promise<Record<PasswordlessMethod, boolean>> {
    if (!realm.magicLinkEnabled && !realm.emailOtpLoginEnabled) {
      return { link: false, code: false };
    }
    const configured = await this.emailService.isConfigured(realm.name);
    return {
      link: configured && !!realm.magicLinkEnabled,
      code: configured && !!realm.emailOtpLoginEnabled,
    };
  }

  /** How long a link or code is valid, in seconds. */
  static expirySeconds(realm: Realm): number {
    return Math.min(
      PASSWORDLESS_MAX_EXPIRY_SECONDS,
      Math.max(
        PASSWORDLESS_MIN_EXPIRY_SECONDS,
        realm.magicLinkExpirySeconds ?? 300,
      ),
    );
  }

  /** The account a username or email address names (see findUserByLoginName). */
  async findUser(realm: Realm, identifier: string): Promise<User | null> {
    const name = (identifier ?? '').trim();
    if (!name || name.length > 320) return null;
    return findUserByLoginName(this.prisma, realm.id, name);
  }

  /**
   * Whether this IP may ask for another email (the realm's IP rate limit,
   * as for the magic-link API).
   */
  async ipAllowed(realm: Realm, ipAddress: string | undefined) {
    if (!ipAddress) return true;
    return (await this.rateLimit.checkIpLimit(ipAddress, realm.id)).allowed;
  }

  /**
   * Starts a passwordless sign-in for whoever `identifier` (a username or
   * an email address) names, and emails them the link or code when they
   * may have one. Returns the browser's cookie value. The result is the
   * same whether or not an email was sent.
   */
  async start(params: {
    realm: Realm;
    method: PasswordlessMethod;
    /** The account `username` names, already looked up (or null). */
    user: User | null;
    username?: string;
    oauthParams: Record<string, string>;
    rememberMe: boolean;
    ipAddress?: string;
    userAgent?: string;
    now?: Date;
  }): Promise<{ browserToken: string; txn: PasswordlessTxn }> {
    const { realm, method } = params;
    const now = params.now ?? new Date();
    const id = randomUUID();
    // An opaque random handle (like the CSRF cookie); only its HMAC is stored.
    const browserToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(
      now.getTime() + PasswordlessLoginService.expirySeconds(realm) * 1000,
    );

    const recipient = await this.recipient(realm, params.user, now);
    let linkSecret: string | null = null;
    let code: string | null = null;
    let requestId: string | null = null;
    if (recipient) {
      if (method === 'link') linkSecret = this.crypto.generateSecret(32);
      else {
        code = randomInt(0, 10 ** PASSWORDLESS_CODE_LENGTH)
          .toString()
          .padStart(PASSWORDLESS_CODE_LENGTH, '0');
      }
      // The per-address count and the audit trail, shared with the API.
      const row = await this.prisma.magicLinkRequest.create({
        data: {
          realmId: realm.id,
          userId: recipient.user.id,
          email: recipient.email,
          tokenHash: this.crypto.hmac(
            HMAC_LINK,
            `${id}:${linkSecret ?? this.crypto.generateSecret(16)}`,
          ),
          expiresAt,
          ipAddress: params.ipAddress,
          userAgent: params.userAgent,
        },
      });
      requestId = row.id;
    }

    const data: PasswordlessTxnData = {
      realmId: realm.id,
      method,
      userId: recipient?.user.id ?? null,
      ...(params.username ? { username: params.username } : {}),
      linkHash: linkSecret ? this.linkHash(id, linkSecret) : null,
      codeHash: code ? this.codeHash(id, code) : null,
      requestId,
      oauthParams: params.oauthParams,
      rememberMe: params.rememberMe,
    };
    await this.prisma.pendingAction.create({
      data: {
        id,
        tokenHash: this.browserHash(browserToken),
        type: PASSWORDLESS_TXN_TYPE,
        data: data as unknown as Prisma.InputJsonValue,
        attempts: 0,
        expiresAt,
      },
    });

    if (recipient) {
      // Not awaited: the answer takes as long whether or not an email goes
      // out, so its timing does not tell which accounts exist.
      void this.sendEmail(realm, recipient, {
        url: linkSecret ? this.linkUrl(realm, id, linkSecret) : null,
        code,
        minutes: Math.max(
          1,
          Math.round(PasswordlessLoginService.expirySeconds(realm) / 60),
        ),
      }).catch((err: unknown) =>
        this.logger.error(
          `Could not send a passwordless sign-in email in realm "${realm.name}": ${(err as Error).message}`,
        ),
      );
    } else {
      this.logger.log(
        `Passwordless sign-in asked for in realm "${realm.name}"; no email sent`,
      );
    }

    return {
      browserToken,
      txn: { id, attempts: 0, expiresAt, data },
    };
  }

  /**
   * The account an email may go to, or null: an enabled account with a
   * verified address, not locked out, under the per-address limit.
   */
  private async recipient(
    realm: Realm,
    user: User | null,
    now: Date,
  ): Promise<{ user: User; email: string } | null> {
    if (!user || !user.enabled || !user.email || !user.emailVerified) {
      return null;
    }
    if (this.bruteForce.checkLocked(realm, user).locked) return null;
    const email = user.email.toLowerCase();
    if (await this.magicLinks.emailLimitReached(realm, email, now)) {
      this.logger.warn(
        `Sign-in email limit reached for user ${user.id} in realm "${realm.name}"`,
      );
      return null;
    }
    return { user, email };
  }

  private async sendEmail(
    realm: Realm,
    recipient: { user: User; email: string },
    content: { url: string | null; code: string | null; minutes: number },
  ): Promise<void> {
    const to = recipient.user.email ?? recipient.email;
    if (content.url) {
      const { subject, html } = await this.magicLinks.renderLinkEmail(
        realm,
        recipient.user.id,
        to,
        content.url,
      );
      await this.emailService.sendEmail(realm.name, to, subject, html);
    } else if (content.code) {
      const locale = await this.themeEmail.localeFor(realm, {
        userId: recipient.user.id,
      });
      const html = this.themeEmail.renderEmail(
        realm,
        'email-otp',
        { code: content.code, minutes: content.minutes, passwordless: true },
        locale,
      );
      await this.emailService.sendEmail(
        realm.name,
        to,
        this.themeEmail.getSubject(realm, 'emailOtpSubject', locale),
        html,
      );
    }
    this.logger.log(
      `Passwordless sign-in ${content.url ? 'link' : 'code'} sent to user ${recipient.user.id}`,
    );
  }

  /** The passwordless sign-in this browser's cookie points to. */
  async findByBrowser(
    realm: Realm,
    browserToken: string | undefined,
  ): Promise<PasswordlessTxn | null> {
    if (!browserToken || browserToken.length > 128) return null;
    const row = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.browserHash(browserToken) },
    });
    return this.toTxn(realm, row);
  }

  /**
   * Checks the code typed in the browser that asked for it. The guess is
   * counted (atomically) before the comparison; a correct code ends the
   * sign-in record, so it works once.
   */
  async verifyCode(
    realm: Realm,
    browserToken: string | undefined,
    code: string | undefined,
    now = new Date(),
  ): Promise<PasswordlessCodeResult> {
    const txn = await this.findByBrowser(realm, browserToken);
    if (!txn || txn.data.method !== 'code') return { kind: 'missing' };
    const { count: reserved } = await this.prisma.pendingAction.updateMany({
      where: {
        id: txn.id,
        type: PASSWORDLESS_TXN_TYPE,
        attempts: { lt: PASSWORDLESS_MAX_CODE_ATTEMPTS },
        expiresAt: { gt: now },
      },
      data: { attempts: { increment: 1 } },
    });
    if (reserved === 0) {
      await this.end(txn.id);
      return {
        kind: txn.expiresAt.getTime() <= now.getTime() ? 'expired' : 'locked',
        txn,
      };
    }

    const typed = (code ?? '').replace(/\s/g, '');
    // Compared in constant time; a sign-in that sent nothing has no code,
    // and is compared against a hash all the same.
    const expected = Buffer.from(
      txn.data.codeHash ?? this.codeHash(txn.id, 'none'),
      'hex',
    );
    const actual = Buffer.from(this.codeHash(txn.id, typed), 'hex');
    const matches =
      !!txn.data.codeHash &&
      /^\d+$/.test(typed) &&
      expected.length === actual.length &&
      timingSafeEqual(expected, actual);
    if (!matches) {
      if (txn.attempts + 1 >= PASSWORDLESS_MAX_CODE_ATTEMPTS) {
        await this.end(txn.id);
        return { kind: 'locked', txn };
      }
      return { kind: 'invalid', txn: { ...txn, attempts: txn.attempts + 1 } };
    }
    if (!(await this.claim(txn, now))) return { kind: 'missing' };
    return { kind: 'ok', txn };
  }

  /**
   * The unexpired sign-in a link token belongs to, without using it (for
   * the page the link opens). Null for anything else.
   */
  async findByLink(
    realm: Realm,
    token: string | undefined,
    now = new Date(),
  ): Promise<PasswordlessTxn | null> {
    const parsed = PasswordlessLoginService.parseLinkToken(token);
    if (!parsed) return null;
    const row = await this.prisma.pendingAction.findUnique({
      where: { id: parsed.id },
    });
    const txn = this.toTxn(realm, row);
    if (
      !txn ||
      txn.data.method !== 'link' ||
      !txn.data.linkHash ||
      txn.expiresAt.getTime() <= now.getTime()
    ) {
      return null;
    }
    const expected = Buffer.from(txn.data.linkHash, 'hex');
    const actual = Buffer.from(this.linkHash(txn.id, parsed.secret), 'hex');
    return expected.length === actual.length &&
      timingSafeEqual(expected, actual)
      ? txn
      : null;
  }

  /**
   * Uses a link: single use, only before it expires. Returns its sign-in,
   * or null when it is invalid, expired or already used.
   */
  async claimLink(
    realm: Realm,
    token: string | undefined,
    now = new Date(),
  ): Promise<PasswordlessTxn | null> {
    const txn = await this.findByLink(realm, token, now);
    if (!txn || !(await this.claim(txn, now))) return null;
    return txn;
  }

  /** Ends a sign-in without a session. */
  async end(id: string): Promise<void> {
    await this.prisma.pendingAction.deleteMany({
      where: { id, type: PASSWORDLESS_TXN_TYPE },
    });
  }

  /**
   * Counts a wrong code against this IP (brute-force protection's per-IP
   * lockout), as a wrong password for an unknown account is.
   */
  async recordWrongCode(realm: Realm, ipAddress: string | undefined) {
    await this.bruteForce.recordIpFailure(realm, ipAddress);
  }

  /** `<id>.<secret>`: the token a link carries. */
  static parseLinkToken(
    token: string | undefined,
  ): { id: string; secret: string } | null {
    if (typeof token !== 'string' || token.length > 200) return null;
    const match =
      /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{64})$/.exec(
        token,
      );
    return match ? { id: match[1], secret: match[2] } : null;
  }

  /** Single use: only one request deletes the row before it expires. */
  private async claim(
    txn: PasswordlessTxn,
    now = new Date(),
  ): Promise<boolean> {
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: {
        id: txn.id,
        type: PASSWORDLESS_TXN_TYPE,
        expiresAt: { gt: now },
      },
    });
    if (count !== 1) return false;
    const { requestId } = txn.data;
    if (requestId) {
      await this.prisma.magicLinkRequest.updateMany({
        where: { id: requestId, status: MagicLinkStatus.PENDING },
        data: { status: MagicLinkStatus.COMPLETED, completedAt: now },
      });
    }
    return true;
  }

  private toTxn(
    realm: Realm,
    row: {
      id: string;
      type: string;
      data: Prisma.JsonValue;
      attempts: number;
      expiresAt: Date;
    } | null,
  ): PasswordlessTxn | null {
    if (!row || row.type !== PASSWORDLESS_TXN_TYPE) return null;
    const data = row.data as unknown as PasswordlessTxnData;
    if (!data || data.realmId !== realm.id) return null;
    return {
      id: row.id,
      attempts: row.attempts,
      expiresAt: row.expiresAt,
      data,
    };
  }

  private linkUrl(realm: Realm, id: string, secret: string): string {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return `${baseUrl}/realms/${encodeURIComponent(realm.name)}/login/passwordless/link?token=${id}.${secret}`;
  }

  private browserHash(token: string): string {
    return this.crypto.hmac(HMAC_BROWSER, token);
  }

  private linkHash(id: string, secret: string): string {
    return this.crypto.hmac(HMAC_LINK, `${id}:${secret}`);
  }

  private codeHash(id: string, code: string): string {
    return this.crypto.hmac(HMAC_CODE, `${id}:${code}`);
  }
}

/** What the page says after any request, whether or not an email went out. */
export function passwordlessSentMessage(method: PasswordlessMethod): string {
  return method === 'link'
    ? serverText('msgPasswordlessLinkSent')
    : serverText('msgPasswordlessCodeSent');
}
