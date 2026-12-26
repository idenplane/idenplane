import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Client, DeviceCode, Prisma, Realm, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { LoginService } from '../login/login.service.js';
import { StepUpService } from '../step-up/step-up.service.js';
import { MfaService } from '../mfa/mfa.service.js';
import { ConsentService } from '../consent/consent.service.js';
import { activeDecision, isDeclined } from '../consent/consent-preferences.js';
import { FlowRuntimeService } from '../auth-flow/flow-runtime.service.js';
import {
  ACR_MFA,
  amrForSessionAcr,
  resolveRequiredAcr,
  satisfiesAcr,
} from '../authn-core/acr.js';

/** The PendingAction type of a device verification in progress. */
export const DEVICE_VERIFICATION_TYPE = 'device_verification';

/** The alphabet of user codes (DeviceService), without look-alikes. */
const USER_CODE_ALPHABET = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

/** What the browser's handle stands for, stored server-side. */
export interface PendingDeviceVerification {
  realmId: string;
  deviceCodeId: string;
  /**
   * When this verification last sent the browser to the login page. A
   * session created after it is a fresh sign-in for this device.
   */
  loginRequestedAt?: string;
  /** Set by "use another account": an older session no longer counts. */
  switchAccount?: boolean;
  /** The user the confirmation screen was shown to. */
  confirmUserId?: string;
}

/** Why a user code or a verification in progress cannot be used. */
export type DeviceCodeProblem = 'invalid' | 'expired' | 'used';

export interface LoadedVerification {
  pendingId: string;
  data: PendingDeviceVerification;
  device: DeviceCode;
  client: Client;
}

/** How the user signed in, as the device's tokens will carry it. */
export interface DeviceAuthContext {
  acr: string;
  amr: string[];
  authTime: Date;
}

/** What the browser's SSO session can do for a device verification. */
export type SessionDecision =
  | { kind: 'ok'; user: User; context: DeviceAuthContext }
  /** Not signed in (or not strongly enough yet): to the login page. */
  | { kind: 'login' }
  /** A fresh sign-in that still does not meet the client's requirement. */
  | { kind: 'insufficient'; user: User }
  /** The client's custom flow binding is broken: nobody signs in. */
  | { kind: 'misconfigured' };

/**
 * The verification side of the device authorization grant (RFC 8628 §3.3):
 * the user types the user_code, signs in through the hosted login like for
 * any other application, and approves or denies on a confirmation screen.
 *
 * While the user signs in, the browser holds only an opaque handle (the
 * DEVICE_REQUEST cookie) to a server-side PendingAction, never the code,
 * so the code does not travel through the login pages, an identity
 * provider or the logs.
 */
@Injectable()
export class DeviceVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly loginService: LoginService,
    private readonly stepUp: StepUpService,
    private readonly mfa: MfaService,
    private readonly consent: ConsentService,
    private readonly flowRuntime: FlowRuntimeService,
  ) {}

  /**
   * A user code as typed (any case, spaces or dashes) in the form it is
   * stored (`ABCD-EFGH`), or null if it cannot be one.
   */
  static normalizeUserCode(input: unknown): string | null {
    if (typeof input !== 'string' || input.length > 64) return null;
    const compact = input.toUpperCase().replace(/[\s-]/g, '');
    if (!USER_CODE_ALPHABET.test(compact)) return null;
    return `${compact.slice(0, 4)}-${compact.slice(4)}`;
  }

  /** Why `device` cannot be approved or denied any more, if it cannot. */
  private problemOf(
    device: DeviceCode,
    now = new Date(),
  ): DeviceCodeProblem | null {
    if (device.approved || device.denied) return 'used';
    if (device.expiresAt <= now) return 'expired';
    return null;
  }

  /**
   * Starts a verification for the code the user typed: a handle for the
   * browser, valid as long as the code is.
   */
  async start(
    realm: Realm,
    rawUserCode: unknown,
  ): Promise<
    | { kind: 'ok'; handle: string; expiresAt: Date }
    | { kind: DeviceCodeProblem }
  > {
    const userCode = DeviceVerificationService.normalizeUserCode(rawUserCode);
    if (!userCode) return { kind: 'invalid' };
    const device = await this.prisma.deviceCode.findUnique({
      where: { userCode },
    });
    if (!device || device.realmId !== realm.id) return { kind: 'invalid' };
    const client = await this.prisma.client.findUnique({
      where: { id: device.clientId },
    });
    if (!client || !client.enabled) return { kind: 'invalid' };
    const problem = this.problemOf(device);
    if (problem) return { kind: problem };

    // The browser's handle: random, only its hash is stored.
    const handle = randomBytes(32).toString('base64url');
    const data: PendingDeviceVerification = {
      realmId: realm.id,
      deviceCodeId: device.id,
    };
    await this.prisma.pendingAction.create({
      data: {
        tokenHash: this.crypto.sha256(handle),
        type: DEVICE_VERIFICATION_TYPE,
        data: data as unknown as Prisma.InputJsonValue,
        expiresAt: device.expiresAt,
      },
    });
    return { kind: 'ok', handle, expiresAt: device.expiresAt };
  }

  /** The verification a browser handle stands for, with its code and client. */
  async load(
    realm: Realm,
    token: string | undefined,
  ): Promise<LoadedVerification | { kind: DeviceCodeProblem | 'missing' }> {
    if (!token) return { kind: 'missing' };
    const row = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
    });
    if (!row || row.type !== DEVICE_VERIFICATION_TYPE) {
      return { kind: 'missing' };
    }
    const data = row.data as unknown as PendingDeviceVerification;
    if (data.realmId !== realm.id) return { kind: 'missing' };
    const device = await this.prisma.deviceCode.findUnique({
      where: { id: data.deviceCodeId },
    });
    // Approved codes are deleted once redeemed, expired ones by the clean-up.
    if (!device || device.realmId !== realm.id) {
      await this.discard(row.id);
      return { kind: row.expiresAt <= new Date() ? 'expired' : 'used' };
    }
    const problem = this.problemOf(device);
    if (problem) {
      await this.discard(row.id);
      return { kind: problem };
    }
    const client = await this.prisma.client.findUnique({
      where: { id: device.clientId },
    });
    if (!client || !client.enabled) {
      await this.discard(row.id);
      return { kind: 'invalid' };
    }
    return { pendingId: row.id, data, device, client };
  }

  /** Records something about the verification in progress. */
  async remember(
    verification: LoadedVerification,
    changes: Partial<PendingDeviceVerification>,
  ): Promise<void> {
    const data = { ...verification.data, ...changes };
    verification.data = data;
    await this.prisma.pendingAction.updateMany({
      where: { id: verification.pendingId, type: DEVICE_VERIFICATION_TYPE },
      data: { data },
    });
  }

  /**
   * Whether the browser's SSO session may approve for this device's client,
   * with the same rules as the authorization endpoint applies before it
   * reuses a session: the session must be valid for the realm, and at least
   * as strong as the client (`requiredAcr`), its custom flow, a risk
   * step-up and the user's own second factor require. A session that is
   * too weak signs in again, once; after that fresh sign-in the request is
   * refused, as the code flow refuses it.
   */
  async evaluateSession(
    realm: Realm,
    verification: LoadedVerification,
    sessionToken: string | undefined,
  ): Promise<SessionDecision> {
    const user = sessionToken
      ? await this.loginService.validateLoginSession(realm, sessionToken)
      : null;
    const loginSession =
      user && sessionToken
        ? await this.loginService.findLoginSession(sessionToken)
        : null;
    if (!user || !loginSession) return { kind: 'login' };

    const requestedAt = verification.data.loginRequestedAt
      ? new Date(verification.data.loginRequestedAt)
      : null;
    const fresh = !!requestedAt && loginSession.createdAt >= requestedAt;
    // "Use another account": the session from before does not count.
    if (verification.data.switchAccount && !fresh) return { kind: 'login' };

    const { client } = verification;
    const binding = await this.flowRuntime.resolveBinding(realm, client);
    if (binding.kind === 'misconfigured') return { kind: 'misconfigured' };

    const sessionAcr = await this.stepUp.getLoginSessionAcr(loginSession);
    const required = resolveRequiredAcr(
      client.requiredAcr,
      await this.stepUp.getRiskRequiredAcr(realm.id, user.id),
      // A user with a second factor (or who must have one) approves with it.
      (await this.mfa.isMfaRequired(realm, user.id)) ? ACR_MFA : null,
      binding.kind === 'bound'
        ? await this.flowRuntime.ssoRequiredAcr(
            realm,
            binding.flow,
            user,
            client.clientId,
          )
        : null,
    );
    if (required && !satisfiesAcr(sessionAcr, required)) {
      return fresh ? { kind: 'insufficient', user } : { kind: 'login' };
    }

    return {
      kind: 'ok',
      user,
      context: {
        acr: sessionAcr,
        // The methods recorded at sign-in while the session is still at that
        // level, otherwise derived from it (as /auth does for SSO).
        amr:
          loginSession.amr?.length && loginSession.satisfiedAcr === sessionAcr
            ? loginSession.amr
            : amrForSessionAcr(sessionAcr),
        authTime: loginSession.createdAt,
      },
    };
  }

  /**
   * Approves or denies the device for `user`, once: the code must still be
   * undecided and unexpired when it is written, and the browser's handle is
   * used up. Returns false if another request decided first, or 'denied'
   * if a remembered refusal leaves nothing the device may receive.
   */
  async decide(
    realm: Realm,
    verification: LoadedVerification,
    user: User,
    approve: boolean,
    context: DeviceAuthContext,
  ): Promise<boolean | 'denied'> {
    // Commit the one-use handle, device decision and any consent history
    // together. A failed grant must not leave a redeemable device code.
    return this.prisma.$transaction(async (db) => {
      if (!(await this.discard(verification.pendingId, db))) return false;
      const { client, device } = verification;
      const requested = DeviceVerificationService.scopesOf(device);
      const previous = approve
        ? await activeDecision(
            db,
            realm.id,
            user.id,
            client.id,
            client.requireConsent,
          )
        : undefined;
      const allowed = previous
        ? requested.filter((s) => !isDeclined(previous, s))
        : requested;
      const narrowed = allowed.length < requested.length;
      const denied = narrowed && !allowed.length;
      const { count } = await db.deviceCode.updateMany({
        where: {
          id: device.id,
          realmId: realm.id,
          approved: false,
          denied: false,
          expiresAt: { gt: new Date() },
        },
        data:
          approve && !denied
            ? {
                approved: true,
                ...(narrowed && { scope: allowed.join(' ') }),
                userId: user.id,
                satisfiedAcr: context.acr,
                amr: context.amr,
                authTime: context.authTime,
              }
            : { denied: true, userId: user.id },
      });
      if (count !== 1) return false;
      if (denied) return 'denied';
      // Remembered like a consent given on the code flow's consent screen.
      if (approve && client.requireConsent) {
        await this.consent.writeGrant(
          db,
          realm.id,
          user.id,
          client.id,
          allowed,
          { previous },
        );
      }
      return true;
    });
  }

  /**
   * Denies the device without a user's decision: a fresh sign-in did not
   * meet the client's requirement, so the device gets access_denied.
   */
  async refuse(realm: Realm, verification: LoadedVerification): Promise<void> {
    await this.discard(verification.pendingId);
    await this.prisma.deviceCode.updateMany({
      where: {
        id: verification.device.id,
        realmId: realm.id,
        approved: false,
        denied: false,
      },
      data: { denied: true },
    });
  }

  /** The scopes the device asked for (`openid` when it named none). */
  static scopesOf(device: Pick<DeviceCode, 'scope'>): string[] {
    return (device.scope ?? 'openid').split(' ').filter(Boolean);
  }

  private async discard(
    pendingId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<boolean> {
    const { count } = await db.pendingAction.deleteMany({
      where: { id: pendingId, type: DEVICE_VERIFICATION_TYPE },
    });
    return count === 1;
  }
}
