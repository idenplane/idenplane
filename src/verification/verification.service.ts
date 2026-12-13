import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';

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
    // Delete existing tokens of the same type for this user
    await this.prisma.verificationToken.deleteMany({
      where: { userId, type },
    });

    const rawToken = this.crypto.generateSecret(32);
    const tokenHash = this.crypto.sha256(rawToken);

    await this.prisma.verificationToken.create({
      data: {
        tokenHash,
        userId,
        type,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      },
    });

    return rawToken;
  }

  /**
   * Like createToken, for a token that is emailed on request (verification
   * resends, password resets): null, and nothing sent, if one of this type
   * was issued to the user less than `cooldownSeconds` ago. Without it,
   * anyone could have any address flooded with mail by repeating the
   * request. Only one token of a type exists at a time, so its creation
   * time is when the last one was sent.
   */
  async createTokenUnlessRecent(
    userId: string,
    type: string,
    expiresInSeconds: number,
    cooldownSeconds = 60,
  ): Promise<string | null> {
    const recent = await this.prisma.verificationToken.findFirst({
      where: {
        userId,
        type,
        createdAt: { gt: new Date(Date.now() - cooldownSeconds * 1000) },
      },
      select: { id: true },
    });
    if (recent) return null;
    return this.createToken(userId, type, expiresInSeconds);
  }

  async createTokenWithHash(
    userId: string,
    type: string,
    expiresInSeconds: number,
    tokenHash: string,
  ): Promise<void> {
    await this.prisma.verificationToken.deleteMany({
      where: { userId, type },
    });

    await this.prisma.verificationToken.create({
      data: {
        tokenHash,
        userId,
        type,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      },
    });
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
    const record = await this.prisma.verificationToken.findUnique({
      where: {
        tokenHash: this.crypto.sha256(rawToken),
        ...(realmId ? { user: { realmId } } : {}),
      },
    });
    if (!record || record.type !== type || record.expiresAt < new Date()) {
      return null;
    }
    return { userId: record.userId };
  }

  /** Reads the verification link without accepting it on a prefetch. */
  async emailVerificationStatus(
    rawToken: string,
    realmId: string,
  ): Promise<'pending' | 'verified' | 'invalid'> {
    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: this.crypto.sha256(rawToken), user: { realmId } },
      include: { user: { select: { emailVerified: true } } },
    });
    if (!record) return 'invalid';
    if (record.type === 'email_verification_used') {
      return record.user.emailVerified ? 'verified' : 'invalid';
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
      const record = await tx.verificationToken.findFirst({ where });
      if (!record) return null;
      // Leave a receipt so revisiting a used link has a meaningful result.
      const { count } = await tx.verificationToken.updateMany({
        where,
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
  ): Promise<{ userId: string } | null> {
    const tokenHash = this.crypto.sha256(rawToken);

    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash, ...(realmId ? { user: { realmId } } : {}) },
    });

    if (!record || record.type !== type) return null;

    // Only a live token of this type can be claimed. In particular a
    // verification receipt remains readable if submitted to another form.
    const { count } = await this.prisma.verificationToken.deleteMany({
      where: { id: record.id, type, expiresAt: { gt: new Date() } },
    });
    return count === 1 ? { userId: record.userId } : null;
  }
}
