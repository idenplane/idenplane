import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';

export const EMAIL_VERIFICATION_TTL_SECONDS = 86_400;
export const PASSWORD_RESET_TTL_SECONDS = 3_600;

@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async createToken(
    userId: string,
    type: string,
    expiresInSeconds: number,
  ): Promise<string> {
    return this.issueToken(this.prisma, userId, type, expiresInSeconds);
  }

  /**
   * Issue mail only for the address the caller will send it to. The user
   * row lock orders issuance with the email-change trigger and makes the
   * per-account resend cooldown apply to concurrent requests.
   */
  async createEmailToken(
    userId: string,
    email: string,
    type: 'email_verification' | 'password_reset',
    expiresInSeconds: number,
    cooldownSeconds = 0,
  ): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      const users = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "users" WHERE "id" = ${userId} AND "email" = ${email} FOR UPDATE
      `;
      if (!users.length) return null;

      if (cooldownSeconds > 0) {
        const recent = await tx.verificationToken.findFirst({
          where: {
            userId,
            type,
            createdAt: { gt: new Date(Date.now() - cooldownSeconds * 1000) },
          },
          select: { id: true },
        });
        if (recent) return null;
      }
      return this.issueToken(
        tx,
        userId,
        type,
        expiresInSeconds,
        this.crypto.sha256(email),
      );
    });
  }

  private async issueToken(
    db: Prisma.TransactionClient,
    userId: string,
    type: string,
    expiresInSeconds: number,
    emailHash?: string,
  ): Promise<string> {
    const rawToken = this.crypto.generateSecret(32);
    await this.storeToken(
      db,
      userId,
      type,
      expiresInSeconds,
      this.crypto.sha256(rawToken),
      emailHash,
    );
    return rawToken;
  }

  async createTokenWithHash(
    userId: string,
    type: string,
    expiresInSeconds: number,
    tokenHash: string,
  ): Promise<void> {
    await this.storeToken(
      this.prisma,
      userId,
      type,
      expiresInSeconds,
      tokenHash,
    );
  }

  private async storeToken(
    db: Prisma.TransactionClient,
    userId: string,
    type: string,
    expiresInSeconds: number,
    tokenHash: string,
    emailHash?: string,
  ): Promise<void> {
    await db.verificationToken.deleteMany({ where: { userId, type } });
    await db.verificationToken.create({
      data: {
        tokenHash,
        ...(emailHash === undefined ? {} : { emailHash }),
        userId,
        type,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      },
    });
  }

  private matchesEmail(record: {
    emailHash: string | null;
    user: { email: string | null };
  }): boolean {
    // Older links have no address hash. The email-change trigger revokes
    // those links too if the address changes after the migration.
    return (
      !!record.user.email &&
      (record.emailHash === null ||
        record.emailHash === this.crypto.sha256(record.user.email))
    );
  }

  private async readToken(rawToken: string, type: string, realmId?: string) {
    const record = await this.prisma.verificationToken.findUnique({
      where: {
        tokenHash: this.crypto.sha256(rawToken),
        ...(realmId ? { user: { realmId } } : {}),
      },
      include: { user: { select: { email: true } } },
    });
    if (!record || record.type !== type || record.expiresAt <= new Date())
      return null;
    const mailToken =
      type === 'password_reset' || type === 'email_verification';
    return mailToken && !this.matchesEmail(record) ? null : record;
  }

  /**
   * The user a token is for, if it is valid, without using it up: for a
   * form that may still be refused (a reused password, say) and should be
   * submittable again with the same link. Call validateToken to use it.
   */
  async peekToken(
    rawToken: string,
    type: string,
    realmId?: string,
  ): Promise<{ userId: string } | null> {
    const record = await this.readToken(rawToken, type, realmId);
    return record ? { userId: record.userId } : null;
  }

  /** Reads the verification link without accepting it on a prefetch. */
  async emailVerificationStatus(
    rawToken: string,
    realmId: string,
  ): Promise<'pending' | 'verified' | 'invalid'> {
    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: this.crypto.sha256(rawToken), user: { realmId } },
      include: { user: { select: { email: true, emailVerified: true } } },
    });
    if (!record || !this.matchesEmail(record)) return 'invalid';
    if (record.type === 'email_verification_used') {
      const expiredLegacyLink =
        record.emailHash === null && record.expiresAt <= new Date();
      return record.user.emailVerified && !expiredLegacyLink
        ? 'verified'
        : 'invalid';
    }
    if (
      record.type !== 'email_verification' ||
      record.expiresAt <= new Date()
    ) {
      return 'invalid';
    }
    return record.user.emailVerified ? 'verified' : 'pending';
  }

  async confirmEmail(rawToken: string, realmId: string) {
    const where = {
      tokenHash: this.crypto.sha256(rawToken),
      type: 'email_verification',
      expiresAt: { gt: new Date() },
      user: { realmId },
    };
    return this.prisma.$transaction(async (tx) => {
      const record = await tx.verificationToken.findFirst({
        where,
        include: { user: { select: { email: true } } },
      });
      if (!record || !this.matchesEmail(record)) return null;
      // Lock the user before writing the token, in the same order as
      // an email change. Recheck the token if the address changed first.
      const users = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "users"
        WHERE "id" = ${record.userId} AND "email" = ${record.user.email}
        FOR UPDATE
      `;
      if (!users.length) return null;
      // Leave a receipt so revisiting a used link has a meaningful result.
      const { count } = await tx.verificationToken.updateMany({
        where: { ...where, expiresAt: { gt: new Date() } },
        data: { type: 'email_verification_used' },
      });
      if (count !== 1) return null;
      return tx.user.update({
        where: { id: record.userId },
        data: { emailVerified: true },
      });
    });
  }

  async validateToken(
    rawToken: string,
    type: string,
    realmId?: string,
  ): Promise<{ userId: string; email: string | null } | null> {
    const record = await this.readToken(rawToken, type, realmId);
    if (!record) return null;

    // Only a live token of this type can be claimed. In particular a
    // verification receipt remains readable if submitted to another form.
    const { count } = await this.prisma.verificationToken.deleteMany({
      where: { id: record.id, type, expiresAt: { gt: new Date() } },
    });
    return count === 1
      ? { userId: record.userId, email: record.user.email }
      : null;
  }
}
