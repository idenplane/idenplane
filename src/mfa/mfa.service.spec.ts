import { MfaService } from './mfa.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

// ── Module-level mocks ────────────────────────────────────────────────
jest.mock('otpauth', () => {
  const mockSecretInstance = { base32: 'MOCKED_BASE32_SECRET' };
  return {
    Secret: Object.assign(
      jest.fn(() => mockSecretInstance),
      {
        fromBase32: jest.fn(() => mockSecretInstance),
      },
    ),
    TOTP: jest.fn(() => ({
      toString: jest.fn(
        () =>
          'otpauth://totp/Idenplane%20(test-realm):user1?secret=MOCKED_BASE32_SECRET&issuer=Idenplane',
      ),
      validate: jest.fn(() => 0), // default: valid token (delta = 0)
    })),
  };
});

jest.mock('qrcode', () => ({
  toDataURL: jest.fn().mockResolvedValue('data:image/png;base64,MOCK_QR_CODE'),
}));

// Re-import after mock setup so we can manipulate instances in tests
import * as OTPAuth from 'otpauth';
import * as QRCode from 'qrcode';

// ── CryptoService mock factory ────────────────────────────────────────
function createMockCryptoService() {
  return {
    generateSecret: jest.fn().mockReturnValue('ABCD1234'),
    sha256: jest.fn().mockImplementation((input: string) => 'hashed_' + input),
    // Encryption at rest: a reversible stand-in, so the tests see the
    // service store the sealed value and use the opened one.
    encryptSecret: jest.fn((v: string) => (v ? `sealed:${v}` : v)),
    decryptSecret: jest.fn((v: string) =>
      v.startsWith('sealed:') ? v.slice('sealed:'.length) : v,
    ),
  };
}

// ── Test suite ────────────────────────────────────────────────────────
describe('MfaService', () => {
  let service: MfaService;
  let prisma: MockPrismaService;
  let crypto: ReturnType<typeof createMockCryptoService>;

  beforeEach(() => {
    prisma = createMockPrismaService();

    // Add methods not present on the default mock
    (prisma.userCredential as any).deleteMany = jest.fn();
    (prisma.recoveryCode as any).findFirst = jest.fn();
    (prisma.recoveryCode as any).create = jest.fn();
    (prisma as any).usedTotpCode = {
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    };

    crypto = createMockCryptoService();
    service = new MfaService(prisma as any, crypto as any);

    // Reset module-level mocks
    jest.clearAllMocks();
  });

  // ────────────────────────────────────────────────────────────────────
  // setupTotp
  // ────────────────────────────────────────────────────────────────────
  describe('setupTotp', () => {
    const pending = {
      id: 'cred-1',
      secretKey: 'sealed:PENDING_SECRET',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      verified: false,
      createdAt: new Date(),
    };

    beforeEach(() => {
      prisma.userCredential.findUnique.mockResolvedValue(null);
      prisma.userCredential.create.mockImplementation(async ({ data }) => ({
        ...data,
      }));
      prisma.userCredential.updateMany.mockResolvedValue({ count: 1 });
    });

    it('reuses the pending secret and QR without a credential write', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(pending);
      const original = await service.setupTotp('user-1', 'test-realm', 'user1');
      await expect(
        service.setupTotp('user-1', 'test-realm', 'user1'),
      ).resolves.toEqual(original);
      expect(original.secret).toBe('PENDING_SECRET');
      expect(prisma.userCredential.create).not.toHaveBeenCalled();
      expect(prisma.userCredential.updateMany).not.toHaveBeenCalled();
      expect(prisma.userCredential.deleteMany).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'replaces an expired or explicitly renewed secret (renew=%s)',
      async (renew) => {
        prisma.userCredential.findUnique.mockResolvedValue({
          ...pending,
          createdAt: renew ? new Date() : new Date(Date.now() - 16 * 60_000),
        });
        const setup = await service.setupTotp(
          'user-1',
          'test-realm',
          'user1',
          renew,
        );
        expect(setup.secret).toBe('MOCKED_BASE32_SECRET');
        expect(prisma.userCredential.updateMany).toHaveBeenCalledWith({
          where: {
            id: pending.id,
            verified: false,
            secretKey: pending.secretKey,
          },
          data: expect.objectContaining({ createdAt: expect.any(Date) }),
        });
      },
    );

    it('should create a new unverified TOTP credential', async () => {
      await service.setupTotp('user-1', 'test-realm', 'user1');

      expect(prisma.userCredential.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-1',
          type: 'totp',
          secretKey: 'sealed:MOCKED_BASE32_SECRET', // encrypted at rest
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
          verified: false,
          createdAt: expect.any(Date),
        },
      });
    });

    it('should construct TOTP with correct issuer label', async () => {
      await service.setupTotp('user-1', 'my-realm', 'john');

      expect(OTPAuth.TOTP).toHaveBeenCalledWith(
        expect.objectContaining({
          issuer: 'Idenplane (my-realm)',
          label: 'john',
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
        }),
      );
    });

    it('should generate a QR code from the otpauth URL', async () => {
      await service.setupTotp('user-1', 'test-realm', 'user1');

      expect(QRCode.toDataURL).toHaveBeenCalledWith(expect.any(String));
    });

    it('should return secret, qrCodeDataUrl, and otpauthUrl', async () => {
      const result = await service.setupTotp('user-1', 'test-realm', 'user1');

      expect(result).toEqual({
        secret: 'MOCKED_BASE32_SECRET',
        qrCodeDataUrl: 'data:image/png;base64,MOCK_QR_CODE',
        otpauthUrl: expect.any(String),
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // verifyAndActivateTotp
  // ────────────────────────────────────────────────────────────────────
  describe('verifyAndActivateTotp', () => {
    const unverifiedCredential = {
      id: 'cred-1',
      userId: 'user-1',
      type: 'totp',
      secretKey: 'MOCKED_BASE32_SECRET',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      verified: false,
      createdAt: new Date(),
    };

    it('expires hosted setup and allows an older pending admin setup', async () => {
      prisma.userCredential.findUnique.mockResolvedValue({
        ...unverifiedCredential,
        createdAt: new Date(Date.now() - 16 * 60_000),
      });
      prisma.userCredential.updateMany.mockResolvedValue({ count: 1 });
      await expect(
        service.verifyAndActivateTotp('user-1', '123456'),
      ).resolves.toBeNull();
      expect(prisma.userCredential.updateMany).not.toHaveBeenCalled();

      await expect(
        service.verifyAndActivateTotp('user-1', '123456', { expires: false }),
      ).resolves.toHaveLength(10);
      expect(prisma.userCredential.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'cred-1',
          verified: false,
          secretKey: unverifiedCredential.secretKey,
        },
        data: { verified: true },
      });
    });

    it('should return null when credential is not found', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(null);

      const result = await service.verifyAndActivateTotp('user-1', '123456');

      expect(result).toBeNull();
    });

    it('should return null when credential is already verified', async () => {
      prisma.userCredential.findUnique.mockResolvedValue({
        ...unverifiedCredential,
        verified: true,
      } as any);

      const result = await service.verifyAndActivateTotp('user-1', '123456');

      expect(result).toBeNull();
    });

    it('should return null when TOTP code is invalid', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        unverifiedCredential as any,
      );

      // Make validate return null (invalid token)
      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => null),
      }));

      const result = await service.verifyAndActivateTotp('user-1', 'bad-code');

      expect(result).toBeNull();
      expect(prisma.userCredential.updateMany).not.toHaveBeenCalled();
      expect((prisma as any).usedTotpCode.create).not.toHaveBeenCalled();
    });

    it.each([30, 60])(
      'refuses the activation code at sign-in and accepts the next %is step',
      async (period) => {
        const credential = { ...unverifiedCredential, period };
        prisma.userCredential.findUnique
          .mockResolvedValueOnce(credential)
          .mockResolvedValue({ ...credential, verified: true });
        prisma.userCredential.updateMany.mockResolvedValue({ count: 1 });

        jest.useFakeTimers();
        try {
          await expect(
            service.verifyAndActivateTotp('user-1', '123456'),
          ).resolves.not.toBeNull();
          expect((prisma as any).usedTotpCode.create).toHaveBeenCalledWith({
            data: {
              userId: 'user-1',
              codeHash: 'hashed_123456',
              expiresAt: new Date(Date.now() + 3 * period * 1000),
            },
          });
          expect(await service.verifyTotp('user-1', '123456')).toBe(false);
          jest.advanceTimersByTime(period * 1000);
          expect(await service.verifyTotp('user-1', '654321')).toBe(true);
        } finally {
          jest.useRealTimers();
        }
      },
    );

    it('does not activate a credential if the code was already claimed', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(unverifiedCredential);
      (prisma as any).usedTotpCode.create.mockRejectedValue({ code: 'P2002' });

      await expect(
        service.verifyAndActivateTotp('user-1', '123456'),
      ).resolves.toBeNull();
      expect(prisma.userCredential.updateMany).not.toHaveBeenCalled();
      expect(prisma.recoveryCode.createMany).not.toHaveBeenCalled();
    });

    it('should mark credential as verified and return recovery codes when code is valid', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        unverifiedCredential as any,
      );
      prisma.userCredential.updateMany.mockResolvedValue({ count: 1 });
      (prisma.recoveryCode as any).deleteMany.mockResolvedValue({} as any);
      (prisma.recoveryCode as any).create.mockResolvedValue({} as any);

      // Valid token (delta = 0)
      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => 0),
      }));

      const result = await service.verifyAndActivateTotp('user-1', '123456');

      expect(result).toBeInstanceOf(Array);
      expect(result).toHaveLength(10);
      expect(prisma.userCredential.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'cred-1',
          verified: false,
          secretKey: unverifiedCredential.secretKey,
          createdAt: { gt: expect.any(Date) },
        },
        data: { verified: true },
      });
    });

    it('should generate recovery codes after successful activation', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        unverifiedCredential as any,
      );
      prisma.userCredential.updateMany.mockResolvedValue({ count: 1 });
      (prisma.recoveryCode as any).deleteMany.mockResolvedValue({} as any);
      (prisma.recoveryCode as any).create.mockResolvedValue({} as any);

      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => 0),
      }));

      await service.verifyAndActivateTotp('user-1', '123456');

      // No unused codes yet: delete any used ones and create 10 new
      expect((prisma.recoveryCode as any).deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
      expect(
        (prisma.recoveryCode as any).createMany.mock.calls[0][0].data,
      ).toHaveLength(10);
    });

    it('keeps the existing recovery codes when another factor already issued them', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        unverifiedCredential as any,
      );
      prisma.userCredential.updateMany.mockResolvedValue({ count: 1 });
      (prisma.recoveryCode as any).count.mockResolvedValue(7);
      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => 0),
      }));

      const result = await service.verifyAndActivateTotp('user-1', '123456');

      expect(result).toEqual([]);
      expect((prisma.recoveryCode as any).deleteMany).not.toHaveBeenCalled();
      expect((prisma.recoveryCode as any).createMany).not.toHaveBeenCalled();
    });

    it('should look up credential by userId_type compound key', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(null);

      await service.verifyAndActivateTotp('user-1', '123456');

      expect(prisma.userCredential.findUnique).toHaveBeenCalledWith({
        where: { userId_type: { userId: 'user-1', type: 'totp' } },
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // verifyTotp
  // ────────────────────────────────────────────────────────────────────
  describe('verifyTotp', () => {
    const verifiedCredential = {
      id: 'cred-1',
      userId: 'user-1',
      type: 'totp',
      secretKey: 'MOCKED_BASE32_SECRET',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      verified: true,
    };

    it('should return false when credential is not found', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(null);

      const result = await service.verifyTotp('user-1', '123456');

      expect(result).toBe(false);
    });

    it('should return false when credential is not verified', async () => {
      prisma.userCredential.findUnique.mockResolvedValue({
        ...verifiedCredential,
        verified: false,
      } as any);

      const result = await service.verifyTotp('user-1', '123456');

      expect(result).toBe(false);
    });

    it('should return false when TOTP code is invalid', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        verifiedCredential as any,
      );

      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => null),
      }));

      const result = await service.verifyTotp('user-1', 'bad-code');

      expect(result).toBe(false);
    });

    it('refuses a valid code that a concurrent request claimed first', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        verifiedCredential as any,
      );
      (prisma as any).usedTotpCode.findFirst.mockResolvedValue(null);
      (prisma as any).usedTotpCode.create.mockRejectedValue(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );
      (prisma as any).usedTotpCode.updateMany.mockResolvedValue({ count: 0 });

      expect(await service.verifyTotp('user-1', '123456')).toBe(false);
    });

    it('accepts a code whose earlier use has expired but is not cleaned up yet', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        verifiedCredential as any,
      );
      (prisma as any).usedTotpCode.findFirst.mockResolvedValue(null);
      (prisma as any).usedTotpCode.create.mockRejectedValue(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );
      (prisma as any).usedTotpCode.updateMany.mockResolvedValue({ count: 1 });

      expect(await service.verifyTotp('user-1', '123456')).toBe(true);
      expect((prisma as any).usedTotpCode.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          userId: 'user-1',
          expiresAt: { lte: expect.any(Date) },
        }),
        data: expect.objectContaining({ expiresAt: expect.any(Date) }),
      });
    });

    it('should return true when TOTP code is valid', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        verifiedCredential as any,
      );

      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => 0),
      }));

      const result = await service.verifyTotp('user-1', '123456');

      expect(result).toBe(true);
    });

    it('should validate with window of 1', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        verifiedCredential as any,
      );

      const mockValidate = jest.fn(() => 1);
      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: mockValidate,
      }));

      await service.verifyTotp('user-1', '123456');

      expect(mockValidate).toHaveBeenCalledWith({ token: '123456', window: 1 });
    });

    it('should reconstruct TOTP from stored credential fields', async () => {
      prisma.userCredential.findUnique.mockResolvedValue(
        verifiedCredential as any,
      );

      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => 0),
      }));

      await service.verifyTotp('user-1', '123456');

      expect(OTPAuth.Secret.fromBase32).toHaveBeenCalledWith(
        'MOCKED_BASE32_SECRET',
      );
      expect(OTPAuth.TOTP).toHaveBeenCalledWith(
        expect.objectContaining({
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
        }),
      );
    });

    it('checks the code against the decrypted seed', async () => {
      prisma.userCredential.findUnique.mockResolvedValue({
        ...verifiedCredential,
        secretKey: 'sealed:MOCKED_BASE32_SECRET',
      } as any);
      (OTPAuth.TOTP as jest.Mock).mockImplementationOnce(() => ({
        toString: jest.fn(),
        validate: jest.fn(() => 0),
      }));

      await service.verifyTotp('user-1', '123456');

      expect(OTPAuth.Secret.fromBase32).toHaveBeenLastCalledWith(
        'MOCKED_BASE32_SECRET',
      );
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // verifyRecoveryCode
  // ────────────────────────────────────────────────────────────────────
  describe('verifyRecoveryCode', () => {
    const NEW_CODE = 'abcdef-ghijkl-mnopqr-stuvwx';

    it('should return false when no matching unused code is found', async () => {
      (prisma.recoveryCode as any).updateMany.mockResolvedValue({ count: 0 });

      const result = await service.verifyRecoveryCode('user-1', NEW_CODE);

      expect(result).toBe(false);
    });

    it('hashes a new code normalised: lower case, without spaces or dashes', async () => {
      await service.verifyRecoveryCode(
        'user-1',
        ' ABCDEF ghijkl-MNOPQR stuvwx ',
      );

      expect(crypto.sha256).toHaveBeenCalledWith('abcdefghijklmnopqrstuvwx');
      expect((prisma.recoveryCode as any).updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          codeHash: { in: ['rc2$hashed_abcdefghijklmnopqrstuvwx'] },
          used: false,
        },
        data: { used: true },
      });
    });

    it('claims the code with one conditional update (no read-then-write race)', async () => {
      (prisma.recoveryCode as any).updateMany.mockResolvedValue({ count: 1 });

      const result = await service.verifyRecoveryCode('user-1', NEW_CODE);

      expect(result).toBe(true);
      expect((prisma.recoveryCode as any).updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.recoveryCode.update).not.toHaveBeenCalled();
      expect((prisma.recoveryCode as any).findMany).not.toHaveBeenCalled();
    });

    it('lets only one of two concurrent uses of the same code succeed', async () => {
      (prisma.recoveryCode as any).updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      const results = await Promise.all([
        service.verifyRecoveryCode('user-1', NEW_CODE),
        service.verifyRecoveryCode('user-1', NEW_CODE),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('still accepts a pre-0.11.0 code by its old hash', async () => {
      (prisma.recoveryCode as any).updateMany.mockResolvedValue({ count: 1 });

      const result = await service.verifyRecoveryCode(
        'user-1',
        ' AB CD 12 34 ',
      );

      expect(result).toBe(true);
      expect((prisma.recoveryCode as any).updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          codeHash: { in: ['rc2$hashed_abcd1234', 'hashed_abcd1234'] },
          used: false,
        },
        data: { used: true },
      });
    });

    it('accepts a pre-0.11.0 code whose hash was rewrapped in Argon2id', async () => {
      (crypto as any).verifyPassword = jest.fn(
        async (hash: string, input: string) =>
          hash === 'argon-of-hashed_abcd1234' && input === 'hashed_abcd1234',
      );
      (prisma.recoveryCode as any).updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      (prisma.recoveryCode as any).findMany.mockResolvedValue([
        { id: 'rc-a', codeHash: 'rc1a$argon-of-other' },
        { id: 'rc-b', codeHash: 'rc1a$argon-of-hashed_abcd1234' },
      ]);

      const result = await service.verifyRecoveryCode('user-1', 'ABCD1234');

      expect(result).toBe(true);
      expect((prisma.recoveryCode as any).updateMany).toHaveBeenLastCalledWith({
        where: {
          id: 'rc-b',
          codeHash: 'rc1a$argon-of-hashed_abcd1234',
          used: false,
        },
        data: { used: true },
      });
    });

    it('spends no Argon2 work on input that is not in the old 8-hex shape', async () => {
      (crypto as any).verifyPassword = jest.fn();

      await service.verifyRecoveryCode('user-1', 'not-a-code-at-all');

      expect((prisma.recoveryCode as any).findMany).not.toHaveBeenCalled();
      expect((crypto as any).verifyPassword).not.toHaveBeenCalled();
    });

    it('refuses an empty code without a lookup', async () => {
      expect(await service.verifyRecoveryCode('user-1', ' - ')).toBe(false);
      expect((prisma.recoveryCode as any).updateMany).not.toHaveBeenCalled();
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // generateRecoveryCodes
  // ────────────────────────────────────────────────────────────────────
  describe('generateRecoveryCodes', () => {
    beforeEach(() => {
      (prisma.recoveryCode as any).deleteMany.mockResolvedValue({ count: 0 });
      (prisma.recoveryCode as any).createMany.mockResolvedValue({ count: 10 });
    });

    it('replaces the existing codes in one transaction', async () => {
      await service.generateRecoveryCodes('user-1');

      expect((prisma.recoveryCode as any).deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('issues 10 distinct 120-bit codes in four groups of six base32 characters', async () => {
      const codes = await service.generateRecoveryCodes('user-1');

      expect(codes).toHaveLength(10);
      expect(new Set(codes).size).toBe(10);
      for (const code of codes) {
        expect(code).toMatch(
          /^[a-z2-7]{6}-[a-z2-7]{6}-[a-z2-7]{6}-[a-z2-7]{6}$/,
        );
      }
    });

    it('stores rc2$ + SHA-256 of each normalised code, never the code', async () => {
      const codes = await service.generateRecoveryCodes('user-1');

      const rows = (prisma.recoveryCode as any).createMany.mock.calls[0][0]
        .data as Array<{ userId: string; codeHash: string }>;
      expect(rows).toEqual(
        codes.map((c) => ({
          userId: 'user-1',
          codeHash: `rc2$hashed_${c.replace(/-/g, '')}`,
        })),
      );
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // getRecoveryCodeStatus
  // ────────────────────────────────────────────────────────────────────
  describe('getRecoveryCodeStatus', () => {
    it('counts unused codes and flags pre-0.11.0 ones', async () => {
      (prisma.recoveryCode as any).findMany.mockResolvedValue([
        { codeHash: 'rc2$' + 'a'.repeat(64) },
        { codeHash: 'rc1a$$argon2id$v=19$...' },
      ]);
      expect(await service.getRecoveryCodeStatus('user-1')).toEqual({
        remaining: 2,
        oldFormat: true,
      });
      (prisma.recoveryCode as any).findMany.mockResolvedValue([
        { codeHash: 'rc2$' + 'a'.repeat(64) },
      ]);
      expect(await service.getRecoveryCodeStatus('user-1')).toEqual({
        remaining: 1,
        oldFormat: false,
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // disableTotp
  // ────────────────────────────────────────────────────────────────────
  describe('disableTotp', () => {
    beforeEach(() => {
      (prisma.userCredential as any).deleteMany.mockResolvedValue({ count: 1 });
      (prisma.recoveryCode as any).deleteMany.mockResolvedValue({ count: 5 });
    });

    it('should delete all TOTP credentials for the user', async () => {
      await service.disableTotp('user-1');

      expect((prisma.userCredential as any).deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', type: 'totp' },
      });
    });

    it('deletes the recovery codes when TOTP was the last factor', async () => {
      (prisma.userCredential as any).findMany.mockResolvedValue([]);

      await service.disableTotp('user-1');

      expect((prisma.recoveryCode as any).deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
    });

    it('keeps the recovery codes while an SMS phone remains', async () => {
      (prisma.userCredential as any).findMany.mockResolvedValue([
        { type: 'sms' },
      ]);

      await service.disableTotp('user-1');

      expect((prisma.recoveryCode as any).deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('disableSms', () => {
    it('removes the phone and pending codes, keeping recovery codes while TOTP remains', async () => {
      (prisma.userCredential as any).findMany.mockResolvedValue([
        { type: 'totp' },
      ]);

      await service.disableSms('user-1');

      expect((prisma.userCredential as any).deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', type: 'sms' },
      });
      expect((prisma as any).otpAttempt.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
      expect((prisma.recoveryCode as any).deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('disableAllFactors', () => {
    it('removes every second factor and the recovery codes', async () => {
      await service.disableAllFactors('user-1');

      expect((prisma.userCredential as any).deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', type: { in: ['totp', 'sms', 'email'] } },
      });
      expect((prisma.recoveryCode as any).deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // isMfaEnabled
  // ────────────────────────────────────────────────────────────────────
  describe('isMfaEnabled', () => {
    it('is true for a verified authenticator app', async () => {
      (prisma.userCredential as any).findMany.mockResolvedValue([
        { type: 'totp' },
      ]);

      expect(await service.isMfaEnabled('user-1')).toBe(true);
    });

    it('is true for a user whose only factor is SMS (fail closed)', async () => {
      (prisma.userCredential as any).findMany.mockResolvedValue([
        { type: 'sms' },
      ]);

      expect(await service.isMfaEnabled('user-1')).toBe(true);
    });

    it('is false without verified factors', async () => {
      (prisma.userCredential as any).findMany.mockResolvedValue([]);

      expect(await service.isMfaEnabled('user-1')).toBe(false);
    });

    it('only counts verified second-factor credentials', async () => {
      await service.isMfaEnabled('user-1');

      expect((prisma.userCredential as any).findMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          verified: true,
          type: { in: ['totp', 'sms', 'email'] },
        },
        select: { type: true },
      });
    });
  });

  describe('isTotpEnabled', () => {
    it('looks only at the TOTP credential', async () => {
      prisma.userCredential.findUnique.mockResolvedValue({
        verified: true,
      } as any);

      expect(await service.isTotpEnabled('user-1')).toBe(true);
      expect(prisma.userCredential.findUnique).toHaveBeenCalledWith({
        where: { userId_type: { userId: 'user-1', type: 'totp' } },
      });
    });
  });

  describe('verifySecondFactor', () => {
    it('rejects an empty code without touching any factor', async () => {
      const spy = jest.spyOn(service, 'verifyTotp');

      expect(
        await service.verifySecondFactor('user-1', {
          method: 'otp',
          code: ' ',
        }),
      ).toEqual({ verified: false });
      expect(spy).not.toHaveBeenCalled();
    });

    it('"otp" tries the authenticator, then a recovery code', async () => {
      jest.spyOn(service, 'verifyTotp').mockResolvedValue(false);
      jest.spyOn(service, 'verifyRecoveryCode').mockResolvedValue(true);

      expect(
        await service.verifySecondFactor('user-1', {
          method: 'otp',
          code: 'abcd1234',
        }),
      ).toEqual({ verified: true, factor: 'recovery' });
    });

    it('"totp" never falls back to recovery codes', async () => {
      jest.spyOn(service, 'verifyTotp').mockResolvedValue(false);
      const recovery = jest.spyOn(service, 'verifyRecoveryCode');

      expect(
        await service.verifySecondFactor('user-1', {
          method: 'totp',
          code: '123456',
        }),
      ).toEqual({ verified: false });
      expect(recovery).not.toHaveBeenCalled();
    });

    it('"sms" checks the code against the challenge it was sent for', async () => {
      const smsOtp = {
        verifyCode: jest.fn().mockResolvedValue({ ok: true, phone: '+201' }),
      };
      const svc = new MfaService(
        prisma as any,
        crypto as any,
        undefined,
        undefined,
        smsOtp as any,
      );

      expect(
        await svc.verifySecondFactor('user-1', {
          method: 'sms',
          code: '123456',
          realmId: 'realm-1',
          purpose: 'login',
          binding: 'challenge-token',
        }),
      ).toEqual({ verified: true, factor: 'sms' });
      expect(smsOtp.verifyCode).toHaveBeenCalledWith({
        realmId: 'realm-1',
        userId: 'user-1',
        purpose: 'login',
        binding: 'challenge-token',
        code: '123456',
      });
    });

    it('"sms" fails closed when the SMS service is not available', async () => {
      expect(
        await service.verifySecondFactor('user-1', {
          method: 'sms',
          code: '123456',
          realmId: 'realm-1',
          purpose: 'login',
          binding: 'challenge-token',
        }),
      ).toEqual({ verified: false });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // isMfaRequired
  // ────────────────────────────────────────────────────────────────────
  describe('isMfaRequired', () => {
    it('requires MFA only for members of managers on an otherwise optional realm', async () => {
      const realm = { id: 'realm-1', mfaRequired: false } as Realm;
      prisma.userCredential.findMany.mockResolvedValue([]);
      prisma.userGroup.findMany.mockImplementation(({ where }) =>
        Promise.resolve(
          where.userId === 'member' ? [{ groupId: 'managers' }] : [],
        ),
      );
      prisma.group.findMany.mockResolvedValue([
        { parentId: null, groupRoles: [] },
      ]);
      prisma.group.findFirst.mockResolvedValue({ id: 'managers' });

      await expect(service.isMfaRequired(realm, 'member')).resolves.toBe(true);
      await expect(service.isMfaRequired(realm, 'other')).resolves.toBe(false);
      expect(prisma.group.findFirst).toHaveBeenCalledTimes(1);
      expect(prisma.group.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: realm.id,
          requireMfa: true,
          id: { in: ['managers'] },
        },
        select: { id: true },
      });
    });

    it('should return true when realm.mfaRequired is true', async () => {
      const realm = { id: 'realm-1', mfaRequired: true } as Realm;

      const result = await service.isMfaRequired(realm, 'user-1');

      expect(result).toBe(true);
      // Should short-circuit, no DB lookup needed
      expect((prisma.userCredential as any).findMany).not.toHaveBeenCalled();
    });

    it('should return true when realm does not require MFA but user has a factor', async () => {
      const realm = { id: 'realm-1', mfaRequired: false } as Realm;
      (prisma.userCredential as any).findMany.mockResolvedValue([
        { type: 'totp' },
      ]);

      expect(await service.isMfaRequired(realm, 'user-1')).toBe(true);
    });

    it('should return false when neither realm requires MFA nor user has a factor', async () => {
      const realm = { id: 'realm-1', mfaRequired: false } as Realm;
      (prisma.userCredential as any).findMany.mockResolvedValue([]);

      expect(await service.isMfaRequired(realm, 'user-1')).toBe(false);
    });

    it('should return true when an organization of the user requires MFA', async () => {
      const realm = { id: 'realm-1', mfaRequired: false } as Realm;
      (prisma.userCredential as any).findMany.mockResolvedValue([]);
      prisma.organizationMember.count.mockResolvedValue(1);

      expect(await service.isMfaRequired(realm, 'user-1')).toBe(true);
      expect(prisma.organizationMember.count).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          organization: { realmId: 'realm-1', enabled: true, requireMfa: true },
        },
      });
    });
  });

  describe('isMfaPolicyRequired', () => {
    it('checks a directly assigned realm role and ignores client roles', async () => {
      const realm = { id: 'realm-1' } as Realm;
      prisma.userRole.findMany.mockResolvedValue([
        { role: { id: 'local', clientId: 'app' } },
        { role: { id: 'global', clientId: null } },
      ]);
      prisma.role.findFirst.mockResolvedValue({ id: 'global' });
      await expect(service.isMfaPolicyRequired(realm, 'member')).resolves.toBe(
        true,
      );
      expect(prisma.role.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: realm.id,
          clientId: null,
          requireMfa: true,
          id: { in: ['global'] },
        },
        select: { id: true },
      });
    });

    it('checks ancestors and realm roles inside their mapped composites', async () => {
      const realm = { id: 'realm-1' } as Realm;
      prisma.userGroup.findMany.mockResolvedValue([{ groupId: 'team' }]);
      prisma.group.findMany
        .mockResolvedValueOnce([{ parentId: 'managers', groupRoles: [] }])
        .mockResolvedValueOnce([
          {
            parentId: null,
            groupRoles: [{ role: { id: 'bundle', clientId: 'app' } }],
          },
        ]);
      prisma.roleComposite.findMany.mockResolvedValueOnce([
        { childRole: { id: 'approver', clientId: null } },
      ]);
      prisma.role.findFirst.mockResolvedValue({ id: 'approver' });
      await expect(service.isMfaPolicyRequired(realm, 'member')).resolves.toBe(
        true,
      );
      expect(prisma.group.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: realm.id,
          requireMfa: true,
          id: { in: ['team', 'managers'] },
        },
        select: { id: true },
      });
      expect(prisma.role.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: realm.id,
          clientId: null,
          requireMfa: true,
          id: { in: ['approver'] },
        },
        select: { id: true },
      });
    });

    it("is the realm's setting, without a lookup, when it is on", async () => {
      const realm = { id: 'realm-1', mfaRequired: true } as Realm;
      expect(await service.isMfaPolicyRequired(realm, 'user-1')).toBe(true);
      expect(prisma.organizationMember.count).not.toHaveBeenCalled();
    });

    it("is an organization's requireMfa otherwise", async () => {
      const realm = { id: 'realm-1', mfaRequired: false } as Realm;
      prisma.organizationMember.count.mockResolvedValueOnce(1);
      expect(await service.isMfaPolicyRequired(realm, 'user-1')).toBe(true);
      prisma.organizationMember.count.mockResolvedValueOnce(0);
      expect(await service.isMfaPolicyRequired(realm, 'user-1')).toBe(false);
    });

    it('does not count a factor the user merely has', async () => {
      const realm = { id: 'realm-1', mfaRequired: false } as Realm;
      (prisma.userCredential as any).findMany.mockResolvedValue([
        { type: 'totp' },
      ]);
      expect(await service.isMfaPolicyRequired(realm, 'user-1')).toBe(false);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // createMfaChallenge
  // ────────────────────────────────────────────────────────────────────
  describe('createMfaChallenge', () => {
    beforeEach(() => {
      prisma.pendingAction.create.mockResolvedValue({} as any);
    });

    it('should create a pending action with type mfa_challenge', async () => {
      await service.createMfaChallenge('user-1', 'realm-1');

      expect(prisma.pendingAction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tokenHash: 'hashed_ABCD1234',
          type: 'mfa_challenge',
        }),
      });
    });

    it('should store userId, realmId and oauthParams in data field', async () => {
      const oauthParams = { redirect_uri: 'http://localhost', state: 'abc' };

      await service.createMfaChallenge('user-1', 'realm-1', oauthParams);

      expect(prisma.pendingAction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          data: {
            userId: 'user-1',
            realmId: 'realm-1',
            oauthParams,
          },
        }),
      });
    });

    it('should set a 5-minute TTL on expiresAt', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);

      await service.createMfaChallenge('user-1', 'realm-1');

      const callArgs = prisma.pendingAction.create.mock.calls[0][0];
      const expiresAt = callArgs.data.expiresAt as Date;
      expect(expiresAt.getTime()).toBe(now + 5 * 60 * 1000);

      jest.restoreAllMocks();
    });

    it('should return the raw token (not the hash)', async () => {
      const token = await service.createMfaChallenge('user-1', 'realm-1');

      // crypto.generateSecret returns 'ABCD1234'
      expect(token).toBe('ABCD1234');
    });

    it('should hash the token before storing', async () => {
      await service.createMfaChallenge('user-1', 'realm-1');

      expect(crypto.sha256).toHaveBeenCalledWith('ABCD1234');
      expect(prisma.pendingAction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tokenHash: 'hashed_ABCD1234',
        }),
      });
    });

    it('should handle undefined oauthParams', async () => {
      await service.createMfaChallenge('user-1', 'realm-1');

      expect(prisma.pendingAction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          data: {
            userId: 'user-1',
            realmId: 'realm-1',
            oauthParams: undefined,
          },
        }),
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // validateMfaChallenge
  // ────────────────────────────────────────────────────────────────────
  describe('validateMfaChallenge', () => {
    it('should return null when no action is found', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue(null);

      const result = await service.validateMfaChallenge('some-token');

      expect(result).toBeNull();
    });

    it('should return null when action type is not mfa_challenge', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        tokenHash: 'hashed_some-token',
        type: 'password_reset',
        data: { userId: 'user-1', realmId: 'realm-1' },
        expiresAt: new Date(Date.now() + 60_000),
      } as any);

      const result = await service.validateMfaChallenge('some-token');

      expect(result).toBeNull();
    });

    it('should return null and delete the action when it is expired', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        tokenHash: 'hashed_some-token',
        type: 'mfa_challenge',
        data: { userId: 'user-1', realmId: 'realm-1' },
        expiresAt: new Date(Date.now() - 60_000), // expired
      } as any);
      prisma.pendingAction.delete.mockResolvedValue({} as any);

      const result = await service.validateMfaChallenge('some-token');

      expect(result).toBeNull();
      expect(prisma.pendingAction.delete).toHaveBeenCalledWith({
        where: { id: 'action-1' },
      });
    });

    it('should delete the action (consume) and return data on valid challenge', async () => {
      const oauthParams = { redirect_uri: 'http://localhost' };
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        tokenHash: 'hashed_some-token',
        type: 'mfa_challenge',
        data: { userId: 'user-1', realmId: 'realm-1', oauthParams },
        expiresAt: new Date(Date.now() + 60_000), // not expired
      } as any);
      prisma.pendingAction.delete.mockResolvedValue({} as any);

      const result = await service.validateMfaChallenge('some-token');

      expect(result).toEqual({
        userId: 'user-1',
        realmId: 'realm-1',
        oauthParams,
      });
      expect(prisma.pendingAction.delete).toHaveBeenCalledWith({
        where: { id: 'action-1' },
      });
    });

    it('should hash the challenge token for lookup', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue(null);

      await service.validateMfaChallenge('my-challenge-token');

      expect(crypto.sha256).toHaveBeenCalledWith('my-challenge-token');
      expect(prisma.pendingAction.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed_my-challenge-token' },
      });
    });

    it('should return oauthParams as undefined when not present in data', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        tokenHash: 'hashed_some-token',
        type: 'mfa_challenge',
        data: { userId: 'user-1', realmId: 'realm-1' },
        expiresAt: new Date(Date.now() + 60_000),
      } as any);
      prisma.pendingAction.delete.mockResolvedValue({} as any);

      const result = await service.validateMfaChallenge('some-token');

      expect(result).toEqual({
        userId: 'user-1',
        realmId: 'realm-1',
        oauthParams: undefined,
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // validateMfaChallengeWithAttemptCheck
  // ────────────────────────────────────────────────────────────────────
  describe('validateMfaChallengeWithAttemptCheck', () => {
    const live = {
      id: 'action-1',
      type: 'mfa_challenge',
      data: { userId: 'user-1', realmId: 'realm-1' },
      expiresAt: new Date(Date.now() + 60_000),
    };

    it('spends an attempt atomically, only on a live challenge under the limit', async () => {
      prisma.pendingAction.updateMany.mockResolvedValue({ count: 1 });
      prisma.pendingAction.findUnique.mockResolvedValue(live as any);

      const result =
        await service.validateMfaChallengeWithAttemptCheck('some-token');

      expect(result).toEqual({
        userId: 'user-1',
        realmId: 'realm-1',
        clientId: undefined,
        oauthParams: undefined,
        primaryAmr: undefined,
      });
      expect(prisma.pendingAction.updateMany).toHaveBeenCalledWith({
        where: {
          tokenHash: 'hashed_some-token',
          type: 'mfa_challenge',
          expiresAt: { gt: expect.any(Date) },
          attempts: { lt: 5 },
        },
        data: { attempts: { increment: 1 } },
      });
    });

    it('returns null and discards the challenge when it is unknown, expired or out of attempts', async () => {
      prisma.pendingAction.updateMany.mockResolvedValue({ count: 0 });
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });

      const result =
        await service.validateMfaChallengeWithAttemptCheck('some-token');

      expect(result).toBeNull();
      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed_some-token', type: 'mfa_challenge' },
      });
      expect(prisma.pendingAction.findUnique).not.toHaveBeenCalled();
    });

    it('lets no more than 5 of many parallel guesses through', async () => {
      let attempts = 0;
      prisma.pendingAction.updateMany.mockImplementation(async () => {
        if (attempts >= 5) return { count: 0 };
        attempts++;
        return { count: 1 };
      });
      prisma.pendingAction.findUnique.mockResolvedValue(live as any);
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });

      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          service.validateMfaChallengeWithAttemptCheck('some-token'),
        ),
      );

      expect(results.filter((r) => r !== null)).toHaveLength(5);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // consumeMfaChallenge
  // ────────────────────────────────────────────────────────────────────
  describe('consumeMfaChallenge', () => {
    it('claims the challenge by tokenHash and reports the win', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });

      await expect(service.consumeMfaChallenge('some-token')).resolves.toBe(
        true,
      );
      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed_some-token', type: 'mfa_challenge' },
      });
    });

    it('reports false when another request already claimed it', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.consumeMfaChallenge('nonexistent')).resolves.toBe(
        false,
      );
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // Required-MFA enrolment
  // ────────────────────────────────────────────────────────────────────
  describe('required-MFA enrolment', () => {
    const future = () => new Date(Date.now() + 60_000);
    const enrollmentAction = (
      data: Record<string, unknown>,
      expiresAt = future(),
    ) =>
      ({
        id: 'pa-1',
        type: 'mfa_enrollment',
        tokenHash: 'hashed_tok',
        data,
        expiresAt,
      }) as any;

    it('stores a hashed, unverified enrolment and returns the raw token', async () => {
      prisma.pendingAction.create.mockResolvedValue({} as any);

      const token = await service.createMfaEnrollment({
        userId: 'u1',
        realmId: 'r1',
        oauthParams: { client_id: 'app' },
        rememberMe: true,
      });

      expect(token).toBe('ABCD1234');
      expect(prisma.pendingAction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tokenHash: 'hashed_ABCD1234',
          type: 'mfa_enrollment',
          data: {
            userId: 'u1',
            realmId: 'r1',
            oauthParams: { client_id: 'app' },
            rememberMe: true,
            verified: false,
          },
        }),
      });
    });

    it('does not return an expired enrolment or another kind of pending action', async () => {
      prisma.pendingAction.findUnique.mockResolvedValueOnce(
        enrollmentAction({ userId: 'u1' }, new Date(Date.now() - 1000)),
      );
      await expect(service.getMfaEnrollment('tok')).resolves.toBeNull();

      prisma.pendingAction.findUnique.mockResolvedValueOnce({
        ...enrollmentAction({ userId: 'u1' }),
        type: 'mfa_challenge',
      });
      await expect(service.getMfaEnrollment('tok')).resolves.toBeNull();
    });

    it('cancels a pending authorization once, even before activation', async () => {
      const pending = {
        userId: 'u1',
        realmId: 'r1',
        verified: false,
        oauthParams: {
          client_id: 'app',
          redirect_uri: 'https://app.example/cb',
        },
      };
      prisma.pendingAction.findUnique.mockResolvedValue(
        enrollmentAction(pending),
      );
      prisma.pendingAction.deleteMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      await expect(service.cancelMfaEnrollment('tok', 'r1')).resolves.toEqual(
        pending,
      );
      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: {
          tokenHash: 'hashed_tok',
          type: 'mfa_enrollment',
          expiresAt: { gt: expect.any(Date) },
        },
      });
      await expect(
        service.cancelMfaEnrollment('tok', 'r1'),
      ).resolves.toBeNull();
    });

    it('does not cancel another realm’s enrolment or a login without a client', async () => {
      prisma.pendingAction.findUnique
        .mockResolvedValueOnce(
          enrollmentAction({
            realmId: 'other',
            oauthParams: {
              client_id: 'app',
              redirect_uri: 'https://app.example/cb',
            },
          }),
        )
        .mockResolvedValueOnce(
          enrollmentAction({ realmId: 'r1', oauthParams: {} }),
        );
      await expect(
        service.cancelMfaEnrollment('tok', 'r1'),
      ).resolves.toBeNull();
      await expect(
        service.cancelMfaEnrollment('tok', 'r1'),
      ).resolves.toBeNull();
      expect(prisma.pendingAction.deleteMany).not.toHaveBeenCalled();
    });

    it('marks the enrolment verified', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue(
        enrollmentAction({ userId: 'u1', verified: false }),
      );
      prisma.pendingAction.update.mockResolvedValue({} as any);

      await service.markMfaEnrollmentVerified('tok');

      expect(prisma.pendingAction.update).toHaveBeenCalledWith({
        where: { id: 'pa-1' },
        data: { data: { userId: 'u1', verified: true, factor: 'totp' } },
      });
    });

    it('consumes a verified enrolment exactly once', async () => {
      prisma.pendingAction.delete
        .mockResolvedValueOnce(
          enrollmentAction({ userId: 'u1', realmId: 'r1', verified: true }),
        )
        .mockRejectedValueOnce(new Error('Record not found'));

      await expect(
        service.consumeVerifiedMfaEnrollment('tok'),
      ).resolves.toMatchObject({ userId: 'u1', verified: true });
      await expect(
        service.consumeVerifiedMfaEnrollment('tok'),
      ).resolves.toBeNull();
    });

    it('refuses to complete an enrolment that never activated TOTP', async () => {
      prisma.pendingAction.delete.mockResolvedValue(
        enrollmentAction({ userId: 'u1', verified: false }),
      );

      await expect(
        service.consumeVerifiedMfaEnrollment('tok'),
      ).resolves.toBeNull();
    });
  });

  // ────────────────────────────────────────────────────────────────────
  // cleanupExpiredActions
  // ────────────────────────────────────────────────────────────────────
  describe('cleanupExpiredActions', () => {
    it('should delete expired MFA challenge and enrolment pending actions', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 3 });
      (prisma as any).usedTotpCode.deleteMany.mockResolvedValue({ count: 0 });

      await service.cleanupExpiredActions();

      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: {
          type: {
            in: [
              'mfa_challenge',
              'mfa_enrollment',
              'sms_enrollment',
              'authn_txn',
            ],
          },
          expiresAt: { lt: expect.any(Date) },
        },
      });
    });

    it('should succeed even when no expired actions exist', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 0 });
      (prisma as any).usedTotpCode.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.cleanupExpiredActions()).resolves.toBeUndefined();

      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledTimes(1);
      expect((prisma as any).usedTotpCode.deleteMany).toHaveBeenCalledTimes(1);
    });
  });
});
