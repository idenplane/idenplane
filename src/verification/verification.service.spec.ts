// Mock JwkService module to avoid importing jose (ESM-only)
jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

import { VerificationService } from './verification.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';

const mockCrypto = {
  generateSecret: jest.fn().mockReturnValue('raw-token-abc'),
  sha256: jest.fn().mockReturnValue('hashed-token-abc'),
  verifyPassword: jest.fn(),
  hashPassword: jest.fn(),
};

describe('VerificationService', () => {
  let service: VerificationService;
  let prisma: MockPrismaService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();
    service = new VerificationService(prisma as any, mockCrypto as any);
  });

  describe('hosted email verification', () => {
    it('does not spend the token when displaying the confirmation page', async () => {
      prisma.verificationToken.findUnique.mockResolvedValue({
        type: 'email_verification',
        expiresAt: new Date(Date.now() + 60_000),
        emailHash: 'hashed-token-abc',
        user: { email: 'same@example.test', emailVerified: false },
      });
      await expect(
        service.emailVerificationStatus('link', 'realm'),
      ).resolves.toBe('pending');
      expect(prisma.verificationToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed-token-abc', user: { realmId: 'realm' } },
        include: { user: { select: { email: true, emailVerified: true } } },
      });
      expect(prisma.verificationToken.delete).not.toHaveBeenCalled();
      expect(prisma.verificationToken.updateMany).not.toHaveBeenCalled();
    });

    it('shows an already verified address when revisiting a used link', async () => {
      prisma.verificationToken.findUnique.mockResolvedValue({
        type: 'email_verification_used',
        emailHash: 'hashed-token-abc',
        user: { email: 'same@example.test', emailVerified: true },
      });
      await expect(
        service.emailVerificationStatus('link', 'realm'),
      ).resolves.toBe('verified');
    });

    it('rejects a verification link for a different address', async () => {
      const stale = {
        type: 'email_verification',
        emailHash: 'hash-of-old-address',
        user: { email: 'new@example.test', emailVerified: false },
        expiresAt: new Date(Date.now() + 60_000),
      };
      prisma.verificationToken.findUnique.mockResolvedValue(stale);
      prisma.verificationToken.findFirst.mockResolvedValue(stale);
      prisma.$transaction.mockImplementation((run) => run(prisma));
      await expect(
        service.emailVerificationStatus('link', 'realm'),
      ).resolves.toBe('invalid');
      await expect(service.confirmEmail('link', 'realm')).resolves.toBeNull();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('recognizes a verification link issued before the upgrade until expiry', async () => {
      const record = {
        type: 'email_verification',
        emailHash: null,
        user: { email: 'same@example.test', emailVerified: false },
        expiresAt: new Date(Date.now() + 60_000),
      };
      prisma.verificationToken.findUnique.mockResolvedValue(record);
      await expect(
        service.emailVerificationStatus('link', 'realm'),
      ).resolves.toBe('pending');
      record.expiresAt = new Date(0);
      await expect(
        service.emailVerificationStatus('link', 'realm'),
      ).resolves.toBe('invalid');
    });

    it.each(['hashed-token-abc', null])(
      'confirms a link once in a transaction (%s)',
      async (emailHash) => {
        prisma.$transaction.mockImplementation((run) => run(prisma));
        prisma.$queryRaw.mockResolvedValue([{ id: 'user-1' }]);
        prisma.verificationToken.findFirst.mockResolvedValue({
          userId: 'user-1',
          emailHash,
          user: { email: 'same@example.test' },
        });
        prisma.verificationToken.updateMany
          .mockResolvedValueOnce({ count: 1 })
          .mockResolvedValueOnce({ count: 0 });
        prisma.user.update.mockResolvedValue({
          id: 'user-1',
          emailVerified: true,
          enabled: false,
        });
        await expect(
          service.confirmEmail('link', 'realm'),
        ).resolves.toMatchObject({ enabled: false });
        await expect(service.confirmEmail('link', 'realm')).resolves.toBeNull();
        expect(prisma.user.update).toHaveBeenCalledTimes(1);
        expect(prisma.user.update).toHaveBeenCalledWith({
          where: { id: 'user-1' },
          data: { emailVerified: true },
        });
      },
    );
  });

  // ─── createEmailToken ───────────────────────────────

  describe('createEmailToken', () => {
    beforeEach(() => {
      prisma.$transaction.mockImplementation((run) => run(prisma));
      prisma.$queryRaw.mockResolvedValue([{ id: 'user-1' }]);
    });

    it('does not issue a link to the address when it no longer belongs to the user', async () => {
      prisma.$queryRaw.mockResolvedValue([]);
      await expect(
        service.createEmailToken(
          'user-1',
          'old@example.test',
          'password_reset',
          3600,
          60,
        ),
      ).resolves.toBeNull();
      expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual([
        'user-1',
        'old@example.test',
      ]);
      expect(prisma.verificationToken.deleteMany).not.toHaveBeenCalled();
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
    });

    it('issues nothing if a token of the type went out within the cooldown', async () => {
      (prisma.verificationToken as any).findFirst.mockResolvedValue({
        id: 't1',
      });

      expect(
        await service.createEmailToken(
          'user-1',
          'same@example.test',
          'password_reset',
          3600,
          60,
        ),
      ).toBeNull();
      expect(prisma.verificationToken.create).not.toHaveBeenCalled();
      const where = (prisma.verificationToken as any).findFirst.mock.calls[0][0]
        .where;
      expect(where).toMatchObject({ userId: 'user-1', type: 'password_reset' });
      expect(Date.now() - where.createdAt.gt.getTime()).toBeGreaterThanOrEqual(
        59_000,
      );
    });

    it('issues a token once the cooldown has passed', async () => {
      (prisma.verificationToken as any).findFirst.mockResolvedValue(null);

      expect(
        await service.createEmailToken(
          'user-1',
          'same@example.test',
          'password_reset',
          3600,
          60,
        ),
      ).toBe('raw-token-abc');
      expect(prisma.verificationToken.create).toHaveBeenCalled();
    });
  });

  // ─── createToken ───────────────────────────────────────────

  describe('createToken', () => {
    it('should delete existing tokens of the same type for the user', async () => {
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 1 });
      prisma.verificationToken.create.mockResolvedValue({});

      await service.createToken('user-1', 'EMAIL_VERIFY', 3600);

      expect(prisma.verificationToken.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', type: 'EMAIL_VERIFY' },
      });
    });

    it('should generate a raw token and hash it', async () => {
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
      prisma.verificationToken.create.mockResolvedValue({});

      await service.createToken('user-1', 'EMAIL_VERIFY', 3600);

      expect(mockCrypto.generateSecret).toHaveBeenCalledWith(32);
      expect(mockCrypto.sha256).toHaveBeenCalledWith('raw-token-abc');
    });

    it('should store the hashed token in the database with correct expiry', async () => {
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
      prisma.verificationToken.create.mockResolvedValue({});

      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);

      await service.createToken('user-1', 'PASSWORD_RESET', 7200);

      expect(prisma.verificationToken.create).toHaveBeenCalledWith({
        data: {
          tokenHash: 'hashed-token-abc',
          userId: 'user-1',
          type: 'PASSWORD_RESET',
          expiresAt: new Date(now + 7200 * 1000),
        },
      });

      jest.restoreAllMocks();
    });

    it('should return the raw (unhashed) token', async () => {
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
      prisma.verificationToken.create.mockResolvedValue({});

      const result = await service.createToken('user-1', 'EMAIL_VERIFY', 3600);

      expect(result).toBe('raw-token-abc');
    });
  });

  // ─── createTokenWithHash ───────────────────────────────────

  describe('createTokenWithHash', () => {
    it('should delete existing tokens of the same type for the user', async () => {
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
      prisma.verificationToken.create.mockResolvedValue({});

      await service.createTokenWithHash(
        'user-1',
        'EMAIL_VERIFY',
        3600,
        'pre-hashed-xyz',
      );

      expect(prisma.verificationToken.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', type: 'EMAIL_VERIFY' },
      });
    });

    it('should store the provided hash (not generate one)', async () => {
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
      prisma.verificationToken.create.mockResolvedValue({});

      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);

      await service.createTokenWithHash(
        'user-1',
        'EMAIL_VERIFY',
        1800,
        'pre-hashed-xyz',
      );

      expect(mockCrypto.generateSecret).not.toHaveBeenCalled();
      expect(prisma.verificationToken.create).toHaveBeenCalledWith({
        data: {
          tokenHash: 'pre-hashed-xyz',
          userId: 'user-1',
          type: 'EMAIL_VERIFY',
          expiresAt: new Date(now + 1800 * 1000),
        },
      });

      jest.restoreAllMocks();
    });

    it('should return void (undefined)', async () => {
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 0 });
      prisma.verificationToken.create.mockResolvedValue({});

      const result = await service.createTokenWithHash(
        'user-1',
        'EMAIL_VERIFY',
        3600,
        'hash',
      );

      expect(result).toBeUndefined();
    });
  });

  // ─── validateToken ─────────────────────────────────────────

  describe('peekToken', () => {
    it('returns the user of a valid token without using it up', async () => {
      prisma.verificationToken.findUnique.mockResolvedValue({
        id: 't1',
        userId: 'user-1',
        type: 'password_reset',
        emailHash: 'hashed-token-abc',
        user: { email: 'same@example.test' },
        expiresAt: new Date(Date.now() + 60_000),
      });

      await expect(
        service.peekToken('raw-token-abc', 'password_reset', 'realm-1'),
      ).resolves.toEqual({ userId: 'user-1' });
      expect(prisma.verificationToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed-token-abc', user: { realmId: 'realm-1' } },
        include: { user: { select: { email: true } } },
      });
      expect(prisma.verificationToken.delete).not.toHaveBeenCalled();
    });

    it.each([
      [
        'of another type',
        { type: 'email_verify', expiresAt: new Date(Date.now() + 60_000) },
      ],
      [
        'expired',
        { type: 'password_reset', expiresAt: new Date(Date.now() - 1) },
      ],
    ])('null for a token %s, and nothing deleted', async (_label, fields) => {
      prisma.verificationToken.findUnique.mockResolvedValue({
        id: 't1',
        userId: 'user-1',
        ...fields,
      });

      await expect(
        service.peekToken('raw-token-abc', 'password_reset'),
      ).resolves.toBeNull();
      expect(prisma.verificationToken.delete).not.toHaveBeenCalled();
    });
  });

  describe('validateToken', () => {
    it('does not remove a token of another type', async () => {
      prisma.verificationToken.findUnique.mockResolvedValue({
        id: 'receipt',
        type: 'email_verification_used',
      });
      await expect(
        service.validateToken('token', 'password_reset', 'realm'),
      ).resolves.toBeNull();
      expect(prisma.verificationToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed-token-abc', user: { realmId: 'realm' } },
        include: { user: { select: { email: true } } },
      });
      expect(prisma.verificationToken.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses an unknown token', async () => {
      prisma.verificationToken.findUnique.mockResolvedValue(null);
      await expect(
        service.validateToken('token', 'password_reset'),
      ).resolves.toBeNull();
      expect(prisma.verificationToken.deleteMany).not.toHaveBeenCalled();
    });

    it.each([
      ['hash-of-old-address', 'new@example.test'],
      [null, null],
    ])(
      'refuses a reset link for an old or absent address (%s)',
      async (emailHash, email) => {
        prisma.verificationToken.findUnique.mockResolvedValue({
          type: 'password_reset',
          expiresAt: new Date(Date.now() + 60_000),
          emailHash,
          user: { email },
        });
        await expect(
          service.peekToken('token', 'password_reset'),
        ).resolves.toBeNull();
        await expect(
          service.validateToken('token', 'password_reset'),
        ).resolves.toBeNull();
        expect(prisma.verificationToken.deleteMany).not.toHaveBeenCalled();
      },
    );

    it('accepts a reset link issued before the upgrade until expiry', async () => {
      const record = {
        id: 'reset',
        type: 'password_reset',
        emailHash: null,
        expiresAt: new Date(Date.now() + 60_000),
        userId: 'user-1',
        user: { email: 'same@example.test' },
      };
      prisma.verificationToken.findUnique.mockResolvedValue(record);
      prisma.verificationToken.deleteMany.mockResolvedValue({ count: 1 });
      await expect(
        service.validateToken('link', 'password_reset', 'realm'),
      ).resolves.toEqual({ userId: 'user-1', email: 'same@example.test' });
      record.expiresAt = new Date(0);
      await expect(
        service.validateToken('link', 'password_reset', 'realm'),
      ).resolves.toBeNull();
      expect(prisma.verificationToken.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('allows only the request that deletes the live reset token to proceed', async () => {
      prisma.verificationToken.findUnique.mockResolvedValue({
        id: 'reset',
        type: 'password_reset',
        emailHash: 'hashed-token-abc',
        expiresAt: new Date(Date.now() + 60_000),
        userId: 'user-1',
        user: { email: 'same@example.test' },
      });
      prisma.verificationToken.deleteMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      await expect(
        service.validateToken('token', 'password_reset'),
      ).resolves.toEqual({ userId: 'user-1', email: 'same@example.test' });
      await expect(
        service.validateToken('token', 'password_reset'),
      ).resolves.toBeNull();
      expect(prisma.verificationToken.deleteMany).toHaveBeenCalledWith({
        where: {
          id: 'reset',
          type: 'password_reset',
          expiresAt: { gt: expect.any(Date) },
        },
      });
    });
  });
});
