import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
} from '@simplewebauthn/server';
import type { Realm, User, WebAuthnCredential } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';

export interface WebAuthnRegistrationChallenge {
  options: PublicKeyCredentialCreationOptionsJSON;
}

export interface WebAuthnAuthenticationChallenge {
  options: PublicKeyCredentialRequestOptionsJSON;
}

/**
 * A relying party other than a realm's own. The admin console registers and
 * checks its passkeys with one (see AdminWebAuthnRp): the realm's WebAuthn
 * switch and RP settings do not apply to it.
 */
export interface WebAuthnRelyingParty {
  id: string;
  name: string;
  /** Origins an assertion may come from. */
  origins: string[];
  userVerificationRequired: boolean;
}

/**
 * The passkey is valid but belongs to someone other than the user the
 * sign-in already identified. Callers that pin a user must fail closed.
 */
export class PasskeyUserMismatchError extends ForbiddenException {
  constructor() {
    super('This passkey belongs to a different account');
  }
}

/**
 * Whether an assertion's userHandle (base64url) is the handle the credential
 * was registered with: the bytes of its owner's user id (see
 * generateRegistrationOptions).
 */
function userHandleMatches(userHandle: string, userId: string): boolean {
  return Buffer.from(userHandle, 'base64url').equals(Buffer.from(userId));
}

@Injectable()
export class WebAuthnService {
  private readonly logger = new Logger(WebAuthnService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    @Optional() private readonly bruteForceService?: BruteForceService,
  ) {}

  // ─── Helpers ──────────────────────────────────────────────────────────

  /**
   * The relying party a ceremony runs under: `rp` when given, else the
   * realm's own, which requires WebAuthn to be enabled for the realm.
   */
  private relyingParty(
    realm: Realm,
    rp?: WebAuthnRelyingParty,
  ): WebAuthnRelyingParty {
    if (rp) return rp;
    if (!realm.webAuthnEnabled) {
      throw new ForbiddenException('WebAuthn is not enabled for this realm');
    }
    const id = this.getRpId(realm);
    return {
      id,
      name: this.getRpName(realm),
      origins: [this.getOrigin(id)],
      userVerificationRequired: realm.webAuthnUserVerificationRequired,
    };
  }

  private getRpId(realm: Realm): string {
    return realm.webAuthnRpId ?? 'localhost';
  }

  private getRpName(realm: Realm): string {
    return realm.webAuthnRpName ?? realm.displayName ?? realm.name;
  }

  private getOrigin(rpId: string): string {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    try {
      const url = new URL(baseUrl);
      // Use rpId with protocol from BASE_URL
      return `${url.protocol}//${rpId}${url.port && url.port !== '80' && url.port !== '443' ? ':' + url.port : ''}`;
    } catch {
      return `https://${rpId}`;
    }
  }

  // ─── Registration ─────────────────────────────────────────────────────

  async generateRegistrationOptions(
    user: User,
    realm: Realm,
    rp?: WebAuthnRelyingParty,
    /**
     * A handle the registration is bound to (a required-MFA enrolment):
     * the challenge is stored under it, so only that enrolment can answer
     * it. Without it the challenge is the user's own (account console).
     */
    binding?: string,
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const party = this.relyingParty(realm, rp);
    const rpId = party.id;
    const rpName = party.name;

    // Get existing credentials to exclude
    const existingCredentials = await this.prisma.webAuthnCredential.findMany({
      where: { userId: user.id },
    });

    const options = await generateRegistrationOptions({
      rpName,
      rpID: rpId,
      userID: Buffer.from(user.id),
      userName: user.username,
      userDisplayName:
        [user.firstName, user.lastName].filter(Boolean).join(' ') ||
        user.username,
      attestationType: 'none',
      excludeCredentials: existingCredentials.map((cred) => ({
        id: cred.credentialId,
        transports: cred.transports,
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: party.userVerificationRequired
          ? 'required'
          : 'preferred',
      },
    });

    // Store challenge in PendingAction for later verification
    await this.storeWebAuthnChallenge(
      WebAuthnService.registrationKey(user.id, binding),
      realm.id,
      'registration',
      options.challenge,
    );

    return options;
  }

  /** The challenge slot of a registration (see generateRegistrationOptions). */
  private static registrationKey(userId: string, binding?: string): string {
    return binding ? `register:${binding}:${userId}` : userId;
  }

  async verifyRegistration(
    user: User,
    realm: Realm,
    response: RegistrationResponseJSON,
    friendlyName?: string,
    rp?: WebAuthnRelyingParty,
    /** The handle the options were bound to, if any. */
    binding?: string,
  ): Promise<WebAuthnCredential> {
    const party = this.relyingParty(realm, rp);
    const rpId = party.id;
    const expectedChallenge = await this.consumeWebAuthnChallenge(
      WebAuthnService.registrationKey(user.id, binding),
      realm.id,
      'registration',
    );

    if (!expectedChallenge) {
      throw new BadRequestException(
        'Registration challenge expired or not found. Please try again.',
      );
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: party.origins,
        expectedRPID: rpId,
        requireUserVerification: party.userVerificationRequired,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`WebAuthn registration verification failed: ${message}`);
      throw new BadRequestException(
        'Registration verification failed: ' + message,
      );
    }

    if (!verification.verified || !verification.registrationInfo) {
      throw new BadRequestException('Registration verification failed');
    }

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;

    // Check for duplicate credential
    const existing = await this.prisma.webAuthnCredential.findUnique({
      where: { credentialId: credential.id },
    });
    if (existing) {
      throw new BadRequestException('This passkey is already registered');
    }

    const stored = await this.prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        realmId: realm.id,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ?? [],
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        friendlyName: friendlyName ?? null,
      },
    });

    this.logger.log(
      `WebAuthn credential registered for user ${user.id} in realm ${realm.id}`,
    );
    return stored;
  }

  // ─── Authentication ────────────────────────────────────────────────────

  async generateAuthenticationOptions(
    realm: Realm,
    userId?: string,
    /**
     * A random handle the browser holds (in a cookie). The challenge is
     * stored under it, so one browser's sign-in can neither replace nor use
     * another's. Without it the legacy per-user / per-realm slot is used.
     */
    binding?: string,
    rp?: WebAuthnRelyingParty,
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const party = this.relyingParty(realm, rp);
    const rpId = party.id;

    let allowCredentials: { id: string; transports: string[] }[] | undefined;
    if (userId) {
      const user = await this.prisma.user.findFirst({
        where: { id: userId, realmId: realm.id },
      });
      if (!user) {
        throw new NotFoundException(`User '${userId}' not found in realm`);
      }
      const credentials = await this.prisma.webAuthnCredential.findMany({
        where: { userId, realmId: realm.id },
      });
      if (credentials.length > 0) {
        allowCredentials = credentials.map((c) => ({
          id: c.credentialId,
          transports: c.transports,
        }));
      }
    }

    const options = await generateAuthenticationOptions({
      rpID: rpId,
      allowCredentials,
      userVerification: party.userVerificationRequired
        ? 'required'
        : 'preferred',
    });

    // Store challenge — keyed by the browser's binding when given, otherwise
    // by user (user-specific) or by realm (usernameless).
    const challengeKey = binding
      ? `login:${binding}`
      : (userId ?? `realm:${realm.id}`);
    await this.storeWebAuthnChallenge(
      challengeKey,
      realm.id,
      'authentication',
      options.challenge,
    );

    return options;
  }

  async verifyAuthentication(
    realm: Realm,
    response: AuthenticationResponseJSON,
    binding?: string,
    /** Throws to refuse the user; runs after verification, before the counter is stored. */
    assertAllowed?: (user: User) => void,
    /**
     * The user the sign-in already identified. A passkey of anyone else is
     * refused with {@link PasskeyUserMismatchError} before its signature is
     * checked, so it cannot count as a use or a failure of that passkey.
     */
    expectedUserId?: string,
    rp?: WebAuthnRelyingParty,
  ): Promise<{ user: User; credential: WebAuthnCredential }> {
    const party = this.relyingParty(realm, rp);
    const rpId = party.id;

    // Find the credential being used
    const credential = await this.prisma.webAuthnCredential.findUnique({
      where: { credentialId: response.id },
      include: { user: true },
    });

    if (!credential) {
      throw new NotFoundException('Passkey not found');
    }

    if (credential.realmId !== realm.id) {
      throw new ForbiddenException('Passkey does not belong to this realm');
    }

    if (expectedUserId !== undefined && credential.userId !== expectedUserId) {
      // Spend the challenge anyway: it was issued for this sign-in only.
      await this.spendBoundChallenge(realm, binding);
      throw new PasskeyUserMismatchError();
    }

    // A discoverable credential (usernameless sign-in, passkey autofill)
    // names its account in userHandle. WebAuthn §7.2 step 6: it must be the
    // account that owns the credential found by its id.
    const userHandle = response.response?.userHandle;
    if (userHandle && !userHandleMatches(userHandle, credential.userId)) {
      await this.spendBoundChallenge(realm, binding);
      throw new ForbiddenException('Passkey does not belong to this account');
    }

    // A bound sign-in uses only its own challenge. Otherwise try the
    // user-specific challenge first, then realm-level (usernameless).
    let expectedChallenge = await this.consumeWebAuthnChallenge(
      binding ? `login:${binding}` : credential.userId,
      realm.id,
      'authentication',
    );

    if (!expectedChallenge && !binding) {
      expectedChallenge = await this.consumeWebAuthnChallenge(
        `realm:${realm.id}`,
        realm.id,
        'authentication',
      );
    }

    if (!expectedChallenge) {
      throw new BadRequestException(
        'Authentication challenge expired or not found. Please try again.',
      );
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: party.origins,
        expectedRPID: rpId,
        credential: {
          id: credential.credentialId,
          publicKey: new Uint8Array(credential.publicKey),
          counter: Number(credential.counter),
          transports: credential.transports,
        },
        requireUserVerification: party.userVerificationRequired,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `WebAuthn authentication verification failed: ${message}`,
      );
      await this.bruteForceService?.recordWebAuthnFailure(
        realm,
        credential.userId,
      );
      throw new BadRequestException(
        'Authentication verification failed: ' + message,
      );
    }

    if (!verification.verified) {
      await this.bruteForceService?.recordWebAuthnFailure(
        realm,
        credential.userId,
      );
      throw new BadRequestException('Authentication verification failed');
    }

    // WebAuthn §6.1.1: an authenticator without a signature counter always
    // reports 0 (most synced passkeys). Only a counter that is in use and
    // did not grow signals a cloned authenticator.
    const newCounter = BigInt(verification.authenticationInfo.newCounter);
    const storedCounter = BigInt(credential.counter);
    const counterInUse = newCounter !== 0n || storedCounter !== 0n;
    if (counterInUse && newCounter <= storedCounter) {
      throw new BadRequestException('Counter rollback detected');
    }
    assertAllowed?.(credential.user);

    // Update counter and lastUsedAt
    await this.prisma.webAuthnCredential.update({
      where: { id: credential.id },
      data: {
        counter: newCounter,
        lastUsedAt: new Date(),
      },
    });

    return { user: credential.user, credential };
  }

  /** Spends a browser-bound sign-in challenge: it was for this attempt only. */
  private async spendBoundChallenge(
    realm: Realm,
    binding: string | undefined,
  ): Promise<void> {
    if (!binding) return;
    await this.consumeWebAuthnChallenge(
      `login:${binding}`,
      realm.id,
      'authentication',
    );
  }

  // ─── Credential management ────────────────────────────────────────────

  async getUserCredentials(userId: string): Promise<WebAuthnCredential[]> {
    return this.prisma.webAuthnCredential.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async removeCredential(
    userId: string,
    realmId: string,
    credentialId: string,
  ): Promise<void> {
    const credential = await this.prisma.webAuthnCredential.findFirst({
      where: { id: credentialId, userId, realmId },
    });

    if (!credential) {
      throw new NotFoundException('Credential not found');
    }

    await this.prisma.webAuthnCredential.delete({
      where: { id: credentialId },
    });
    this.logger.log(
      `WebAuthn credential ${credentialId} removed for user ${userId}`,
    );
  }

  /**
   * Remove every passkey of the user in this realm (an admin's full MFA
   * reset). Returns how many were removed.
   */
  async removeAllCredentials(userId: string, realmId: string): Promise<number> {
    const { count } = await this.prisma.webAuthnCredential.deleteMany({
      where: { userId, realmId },
    });
    if (count > 0) {
      this.logger.log(
        `${count} WebAuthn credential(s) removed for user ${userId}`,
      );
    }
    return count;
  }

  /** How many passkeys the user has in this realm. */
  async countCredentials(userId: string, realmId: string): Promise<number> {
    return this.prisma.webAuthnCredential.count({
      where: { userId, realmId },
    });
  }

  async hasCredentials(userId: string, realmId: string): Promise<boolean> {
    const count = await this.prisma.webAuthnCredential.count({
      where: { userId, realmId },
    });
    return count > 0;
  }

  // ─── Challenge store (via PendingAction) ──────────────────────────────

  private async storeWebAuthnChallenge(
    key: string,
    realmId: string,
    type: 'registration' | 'authentication',
    challenge: string,
  ): Promise<void> {
    const actionType = `webauthn_${type}_challenge`;
    const tokenHash = this.crypto.sha256(`${key}:${realmId}:${actionType}`);

    // Upsert (delete old, create new) to handle repeated requests
    await this.prisma.pendingAction.deleteMany({
      where: { tokenHash },
    });

    await this.prisma.pendingAction.create({
      data: {
        tokenHash,
        type: actionType,
        data: { key, realmId, challenge },
        expiresAt: new Date(Date.now() + 5 * 60 * 1000), // 5-minute TTL
      },
    });
  }

  private async consumeWebAuthnChallenge(
    key: string,
    realmId: string,
    type: 'registration' | 'authentication',
  ): Promise<string | null> {
    const actionType = `webauthn_${type}_challenge`;
    const tokenHash = this.crypto.sha256(`${key}:${realmId}:${actionType}`);

    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash },
    });

    if (!action || action.type !== actionType) return null;
    if (action.expiresAt < new Date()) {
      await this.prisma.pendingAction.delete({ where: { id: action.id } });
      return null;
    }

    await this.prisma.pendingAction.delete({ where: { id: action.id } });

    const data = action.data as Record<string, unknown>;
    return data['challenge'] as string;
  }
}
