import { UnauthorizedException } from '@nestjs/common';
import { LoginService } from './login.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm, User } from '@prisma/client';

// ---------------------------------------------------------------------------
// Helpers & fixtures
// ---------------------------------------------------------------------------

const FAKE_TOKEN_RAW = 'aabbccdd00112233eeff44556677';
const FAKE_TOKEN_HASH = 'hashed-login-session-token';

const realm: Realm = {
  id: 'realm-1',
  name: 'test-realm',
  displayName: 'Test Realm',
  enabled: true,
  accessTokenLifespan: 300,
  refreshTokenLifespan: 1800,
  smtpHost: null,
  smtpPort: 587,
  smtpUser: null,
  smtpPassword: null,
  smtpFrom: null,
  smtpSecure: false,
  passwordMinLength: 8,
  passwordRequireUppercase: false,
  passwordRequireLowercase: false,
  passwordRequireDigits: false,
  passwordRequireSpecialChars: false,
  passwordHistoryCount: 0,
  passwordMaxAgeDays: 0,
  bruteForceEnabled: true,
  maxLoginFailures: 5,
  lockoutDuration: 900,
  failureResetTime: 600,
  permanentLockoutAfter: 0,
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
} as Realm;

const dbUser: User = {
  id: 'user-1',
  realmId: realm.id,
  username: 'testuser',
  email: 'test@example.com',
  emailVerified: true,
  firstName: 'Test',
  lastName: 'User',
  enabled: true,
  passwordHash: '$argon2id$hashed',
  federationLink: null,
  passwordChangedAt: null,
  lockedUntil: null,
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
} as User;

const federatedUser: User = {
  ...dbUser,
  id: 'user-fed-1',
  username: 'ldapuser',
  federationLink: 'federation-1',
  passwordHash: null,
};

// ---------------------------------------------------------------------------
// Mock factories
// ---------------------------------------------------------------------------

function createMockCryptoService() {
  return {
    hashPassword: jest.fn(),
    verifyPassword: jest.fn(),
    generateSecret: jest.fn().mockReturnValue(FAKE_TOKEN_RAW),
    sha256: jest.fn().mockReturnValue(FAKE_TOKEN_HASH),
  };
}

function createMockBruteForceService() {
  return {
    checkLocked: jest.fn().mockReturnValue({ locked: false }),
    checkIpLocked: jest.fn().mockResolvedValue({ locked: false }),
    recordFailure: jest.fn().mockResolvedValue(undefined),
    recordIpFailure: jest.fn().mockResolvedValue(undefined),
    resetFailures: jest.fn().mockResolvedValue(undefined),
  };
}

function createMockFederationService() {
  return {
    authenticateViaFederation: jest.fn(),
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

/**
 * PasswordVerificationService has its own spec; here it defers to the
 * crypto mock so these tests keep driving the result with verifyPassword.
 */
function passwordsBackedBy(crypto: { verifyPassword: jest.Mock }) {
  return {
    verifyUserPassword: (user: { passwordHash: string }, password: string) =>
      crypto.verifyPassword(user.passwordHash, password),
    equalizeTiming: jest.fn().mockResolvedValue(undefined),
  };
}

describe('LoginService', () => {
  let service: LoginService;
  let prisma: MockPrismaService;
  let crypto: ReturnType<typeof createMockCryptoService>;
  let bruteForce: ReturnType<typeof createMockBruteForceService>;
  let federation: ReturnType<typeof createMockFederationService>;

  beforeEach(() => {
    prisma = createMockPrismaService();
    crypto = createMockCryptoService();
    bruteForce = createMockBruteForceService();
    federation = createMockFederationService();

    service = new LoginService(
      prisma as any,
      crypto as any,
      bruteForce as any,
      passwordsBackedBy(crypto) as any,
      federation as any,
    );
  });

  // -----------------------------------------------------------------------
  // validateCredentials — local login (happy path)
  // -----------------------------------------------------------------------

  describe('validateCredentials', () => {
    describe('beforePasswordCheck (sign-in CAPTCHA)', () => {
      it('runs with the account before the password is checked', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(true);
        const check = jest.fn().mockResolvedValue(undefined);

        await service.validateCredentials(
          realm,
          'testuser',
          'pass',
          '1.2.3.4',
          {
            beforePasswordCheck: check,
          },
        );

        expect(check).toHaveBeenCalledWith(dbUser);
        expect(check.mock.invocationCallOrder[0]).toBeLessThan(
          crypto.verifyPassword.mock.invocationCallOrder[0],
        );
      });

      it('runs with null for an unknown username', async () => {
        prisma.user.findUnique.mockResolvedValue(null);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: false,
        });
        const check = jest.fn().mockResolvedValue(undefined);

        await expect(
          service.validateCredentials(realm, 'nobody', 'pass', '1.2.3.4', {
            beforePasswordCheck: check,
          }),
        ).rejects.toThrow('Invalid credentials');
        expect(check).toHaveBeenCalledWith(null);
      });

      it('answers with what it throws, without checking the password or counting a failure', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(false);

        await expect(
          service.validateCredentials(realm, 'testuser', 'wrong', '1.2.3.4', {
            beforePasswordCheck: () =>
              Promise.reject(new UnauthorizedException('Invalid credentials')),
          }),
        ).rejects.toThrow('Invalid credentials');
        expect(crypto.verifyPassword).not.toHaveBeenCalled();
        expect(bruteForce.recordFailure).not.toHaveBeenCalled();
        expect(bruteForce.recordIpFailure).not.toHaveBeenCalled();
      });

      it('is not reached while the client IP is locked out', async () => {
        bruteForce.checkIpLocked.mockResolvedValue({ locked: true });
        const check = jest.fn();

        await expect(
          service.validateCredentials(realm, 'testuser', 'pass', '1.2.3.4', {
            beforePasswordCheck: check,
          }),
        ).rejects.toThrow('Invalid credentials');
        expect(check).not.toHaveBeenCalled();
      });
    });

    describe('successful local login', () => {
      it('should return the user when credentials are valid', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(true);

        const result = await service.validateCredentials(
          realm,
          'testuser',
          'correct-password',
          '127.0.0.1',
        );

        expect(result).toEqual(dbUser);
      });

      it('signs a local user in by e-mail address', async () => {
        prisma.user.findUnique.mockResolvedValue(null);
        prisma.user.findMany.mockResolvedValue([dbUser]);
        crypto.verifyPassword.mockResolvedValue(true);

        const result = await service.validateCredentials(
          realm,
          'TEST@example.com',
          'correct-password',
        );

        expect(result).toEqual(dbUser);
      });

      it('refuses an address two accounts share in different case', async () => {
        prisma.user.findUnique.mockResolvedValue(null);
        prisma.user.findMany.mockResolvedValue([
          dbUser,
          { ...dbUser, id: 'user-2' },
        ]);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: false,
        });

        await expect(
          service.validateCredentials(
            realm,
            'test@example.com',
            'correct-password',
          ),
        ).rejects.toThrow('Invalid credentials');
      });

      it('should look up the user by realmId and username', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(true);

        await service.validateCredentials(realm, 'testuser', 'pass');

        expect(prisma.user.findUnique).toHaveBeenCalledWith({
          where: {
            realmId_username: { realmId: realm.id, username: 'testuser' },
          },
        });
      });

      it('should verify the password against the stored hash', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(true);

        await service.validateCredentials(
          realm,
          'testuser',
          'correct-password',
        );

        expect(crypto.verifyPassword).toHaveBeenCalledWith(
          dbUser.passwordHash,
          'correct-password',
        );
      });

      it('should reset brute-force failures on successful login', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(true);

        await service.validateCredentials(
          realm,
          'testuser',
          'correct-password',
        );

        expect(bruteForce.resetFailures).toHaveBeenCalledWith(
          realm.id,
          dbUser.id,
        );
      });

      it('should check the brute-force lock status before verifying password', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(true);

        await service.validateCredentials(
          realm,
          'testuser',
          'correct-password',
        );

        expect(bruteForce.checkLocked).toHaveBeenCalledWith(realm, dbUser);
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — wrong password
    // -----------------------------------------------------------------------

    describe('wrong password', () => {
      it('should throw UnauthorizedException when password is incorrect', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(false);

        await expect(
          service.validateCredentials(
            realm,
            'testuser',
            'wrong-password',
            '10.0.0.1',
          ),
        ).rejects.toThrow(UnauthorizedException);
      });

      it('should record a brute-force failure when password is incorrect', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(false);

        await expect(
          service.validateCredentials(
            realm,
            'testuser',
            'wrong-password',
            '10.0.0.1',
          ),
        ).rejects.toThrow(UnauthorizedException);

        expect(bruteForce.recordFailure).toHaveBeenCalledWith(
          realm,
          dbUser.id,
          '10.0.0.1',
        );
      });

      it('should not reset failures when password is incorrect', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(false);

        await expect(
          service.validateCredentials(realm, 'testuser', 'wrong-password'),
        ).rejects.toThrow(UnauthorizedException);

        expect(bruteForce.resetFailures).not.toHaveBeenCalled();
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — disabled user
    // -----------------------------------------------------------------------

    describe('disabled user', () => {
      it('should throw UnauthorizedException when user is disabled', async () => {
        prisma.user.findUnique.mockResolvedValue({ ...dbUser, enabled: false });

        await expect(
          service.validateCredentials(realm, 'testuser', 'correct-password'),
        ).rejects.toThrow(UnauthorizedException);
      });

      it('should not verify password for a disabled local user', async () => {
        prisma.user.findUnique.mockResolvedValue({ ...dbUser, enabled: false });

        await expect(
          service.validateCredentials(realm, 'testuser', 'correct-password'),
        ).rejects.toThrow(UnauthorizedException);

        expect(crypto.verifyPassword).not.toHaveBeenCalled();
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — locked user (brute-force)
    // -----------------------------------------------------------------------

    describe('locked user (brute-force)', () => {
      it('should throw UnauthorizedException with lock message when user is locked', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        bruteForce.checkLocked.mockReturnValue({
          locked: true,
          lockedUntil: new Date(Date.now() + 900_000),
        });

        await expect(
          service.validateCredentials(realm, 'testuser', 'correct-password'),
        ).rejects.toThrow('Account is temporarily locked');
      });

      it('should not verify password when user is locked', async () => {
        prisma.user.findUnique.mockResolvedValue(dbUser);
        bruteForce.checkLocked.mockReturnValue({ locked: true });

        await expect(
          service.validateCredentials(realm, 'testuser', 'correct-password'),
        ).rejects.toThrow(UnauthorizedException);

        expect(crypto.verifyPassword).not.toHaveBeenCalled();
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — federation user (user.federationLink exists)
    // -----------------------------------------------------------------------

    describe('federation user (user.federationLink exists)', () => {
      it('signs a federated user in by e-mail address, binding with their username', async () => {
        prisma.user.findUnique.mockResolvedValue(null);
        prisma.user.findMany.mockResolvedValue([federatedUser]);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: true,
          userId: federatedUser.id,
        });

        await service.validateCredentials(
          realm,
          'ldap.user@example.com',
          'ldap-password',
        );

        expect(federation.authenticateViaFederation).toHaveBeenCalledWith(
          realm.id,
          federatedUser.username,
          'ldap-password',
        );
      });

      it('should authenticate via federation service when user has a federationLink', async () => {
        prisma.user.findUnique.mockResolvedValue(federatedUser);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: true,
          userId: federatedUser.id,
        });

        const result = await service.validateCredentials(
          realm,
          'ldapuser',
          'ldap-password',
        );

        expect(result).toEqual(federatedUser);
        expect(federation.authenticateViaFederation).toHaveBeenCalledWith(
          realm.id,
          'ldapuser',
          'ldap-password',
        );
      });

      it('should reset failures on successful federation login', async () => {
        prisma.user.findUnique.mockResolvedValue(federatedUser);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: true,
          userId: federatedUser.id,
        });

        await service.validateCredentials(realm, 'ldapuser', 'ldap-password');

        expect(bruteForce.resetFailures).toHaveBeenCalledWith(
          realm.id,
          federatedUser.id,
        );
      });

      it('should check brute-force lock status for federated users', async () => {
        prisma.user.findUnique.mockResolvedValue(federatedUser);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: true,
          userId: federatedUser.id,
        });

        await service.validateCredentials(realm, 'ldapuser', 'ldap-password');

        expect(bruteForce.checkLocked).toHaveBeenCalledWith(
          realm,
          federatedUser,
        );
      });

      it('should throw when disabled federated user attempts login', async () => {
        prisma.user.findUnique.mockResolvedValue({
          ...federatedUser,
          enabled: false,
        });

        await expect(
          service.validateCredentials(realm, 'ldapuser', 'ldap-password'),
        ).rejects.toThrow(UnauthorizedException);

        expect(federation.authenticateViaFederation).not.toHaveBeenCalled();
      });

      it('should throw when locked federated user attempts login', async () => {
        prisma.user.findUnique.mockResolvedValue(federatedUser);
        bruteForce.checkLocked.mockReturnValue({ locked: true });

        await expect(
          service.validateCredentials(realm, 'ldapuser', 'ldap-password'),
        ).rejects.toThrow('Account is temporarily locked');

        expect(federation.authenticateViaFederation).not.toHaveBeenCalled();
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — federation failed
    // -----------------------------------------------------------------------

    describe('federation authentication failed', () => {
      it('should record failure and throw when federation rejects credentials', async () => {
        prisma.user.findUnique.mockResolvedValue(federatedUser);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: false,
        });

        await expect(
          service.validateCredentials(
            realm,
            'ldapuser',
            'bad-password',
            '10.0.0.5',
          ),
        ).rejects.toThrow(UnauthorizedException);

        expect(bruteForce.recordFailure).toHaveBeenCalledWith(
          realm,
          federatedUser.id,
          '10.0.0.5',
        );
      });

      it('should not reset failures when federation auth fails', async () => {
        prisma.user.findUnique.mockResolvedValue(federatedUser);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: false,
        });

        await expect(
          service.validateCredentials(realm, 'ldapuser', 'bad-password'),
        ).rejects.toThrow(UnauthorizedException);

        expect(bruteForce.resetFailures).not.toHaveBeenCalled();
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — user not found locally, federation available (LDAP import)
    // -----------------------------------------------------------------------

    describe('user not found locally but federation available', () => {
      it('should try LDAP import and return the imported user', async () => {
        const importedUser = {
          ...dbUser,
          id: 'imported-user-1',
          username: 'newldapuser',
          federationLink: 'federation-1',
        };

        prisma.user.findUnique
          .mockResolvedValueOnce(null) // first lookup: user not found
          .mockResolvedValueOnce(importedUser); // second lookup: after federation import
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: true,
          userId: importedUser.id,
        });

        const result = await service.validateCredentials(
          realm,
          'newldapuser',
          'ldap-password',
        );

        expect(result).toEqual(importedUser);
        expect(federation.authenticateViaFederation).toHaveBeenCalledWith(
          realm.id,
          'newldapuser',
          'ldap-password',
          expect.objectContaining({
            beforePasswordCheck: expect.any(Function),
            onWrongPassword: expect.any(Function),
          }),
        );
        expect(bruteForce.resetFailures).toHaveBeenCalledWith(
          realm.id,
          importedUser.id,
        );
      });

      it('applies the lockout of a user renamed in LDAP (found under the new name)', async () => {
        const renamed = {
          ...dbUser,
          id: 'renamed-1',
          username: 'old.name',
          federationLink: 'federation-1',
        };
        prisma.user.findUnique.mockResolvedValue(null);
        // The federation runs the hooks with the account it found by UUID.
        federation.authenticateViaFederation.mockImplementation(
          async (
            _realmId: string,
            _username: string,
            password: string,
            hooks: {
              beforePasswordCheck: (u: unknown) => void;
              onWrongPassword: (u: unknown) => Promise<void>;
            },
          ) => {
            await hooks.beforePasswordCheck(renamed);
            if (password !== 'right') {
              await hooks.onWrongPassword(renamed);
              return { authenticated: false };
            }
            return { authenticated: true, userId: renamed.id };
          },
        );

        await expect(
          service.validateCredentials(
            realm,
            'new.name',
            'wrong',
            '203.0.113.9',
          ),
        ).rejects.toThrow(UnauthorizedException);
        expect(bruteForce.recordFailure).toHaveBeenCalledWith(
          realm,
          renamed.id,
          '203.0.113.9',
        );

        bruteForce.checkLocked.mockReturnValue({ locked: true });
        await expect(
          service.validateCredentials(realm, 'new.name', 'right'),
        ).rejects.toThrow(/locked/i);
        expect(bruteForce.checkLocked).toHaveBeenCalledWith(realm, renamed);
      });

      it('should throw when LDAP auth succeeds but imported user is not found', async () => {
        prisma.user.findUnique
          .mockResolvedValueOnce(null) // first lookup: user not found
          .mockResolvedValueOnce(null); // second lookup: still not found after import
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: true,
          userId: 'missing-user-id',
        });

        await expect(
          service.validateCredentials(realm, 'newldapuser', 'ldap-password'),
        ).rejects.toThrow(UnauthorizedException);
      });

      it('should throw when LDAP auth fails for unknown user', async () => {
        prisma.user.findUnique.mockResolvedValueOnce(null);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: false,
        });

        await expect(
          service.validateCredentials(realm, 'newldapuser', 'wrong-password'),
        ).rejects.toThrow(UnauthorizedException);
      });

      it('should throw when LDAP auth succeeds but no userId returned', async () => {
        prisma.user.findUnique.mockResolvedValueOnce(null);
        federation.authenticateViaFederation.mockResolvedValue({
          authenticated: true,
          // no userId
        });

        await expect(
          service.validateCredentials(realm, 'newldapuser', 'ldap-password'),
        ).rejects.toThrow(UnauthorizedException);
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — user not found, no federation
    // -----------------------------------------------------------------------

    describe('user not found, no federation', () => {
      it('should throw UnauthorizedException when user does not exist and no federation', async () => {
        // Create service without federation
        const serviceNoFed = new LoginService(
          prisma as any,
          crypto as any,
          bruteForce as any,
          passwordsBackedBy(crypto) as any,
          undefined, // no federation service
        );

        prisma.user.findUnique.mockResolvedValue(null);

        await expect(
          serviceNoFed.validateCredentials(
            realm,
            'nonexistent',
            'any-password',
          ),
        ).rejects.toThrow(UnauthorizedException);
      });

      it('spends a password check on an unknown or disabled user (timing)', async () => {
        const passwords = passwordsBackedBy(crypto);
        const serviceNoFed = new LoginService(
          prisma as any,
          crypto as any,
          bruteForce as any,
          passwords as any,
          undefined,
        );

        prisma.user.findUnique.mockResolvedValue(null);
        await expect(
          serviceNoFed.validateCredentials(realm, 'nonexistent', 'pw-1'),
        ).rejects.toThrow(UnauthorizedException);
        expect(passwords.equalizeTiming).toHaveBeenCalledWith('pw-1');

        prisma.user.findUnique.mockResolvedValue({
          id: 'u-1',
          enabled: false,
          passwordHash: '$argon2id$dummy',
          federationLink: null,
        });
        await expect(
          serviceNoFed.validateCredentials(realm, 'disabled', 'pw-2'),
        ).rejects.toThrow(UnauthorizedException);
        expect(passwords.equalizeTiming).toHaveBeenCalledWith('pw-2');
      });

      it('should not call federation service when it is not injected', async () => {
        const serviceNoFed = new LoginService(
          prisma as any,
          crypto as any,
          bruteForce as any,
          passwordsBackedBy(crypto) as any,
          undefined,
        );

        prisma.user.findUnique.mockResolvedValue(null);

        await expect(
          serviceNoFed.validateCredentials(
            realm,
            'nonexistent',
            'any-password',
          ),
        ).rejects.toThrow(UnauthorizedException);

        expect(federation.authenticateViaFederation).not.toHaveBeenCalled();
      });

      it('counts the failure towards the per-IP lockout', async () => {
        const serviceNoFed = new LoginService(
          prisma as any,
          crypto as any,
          bruteForce as any,
          passwordsBackedBy(crypto) as any,
          undefined,
        );
        prisma.user.findUnique.mockResolvedValue(null);

        await expect(
          serviceNoFed.validateCredentials(
            realm,
            'nobody',
            'pw',
            '203.0.113.9',
          ),
        ).rejects.toThrow('Invalid credentials');

        expect(bruteForce.recordIpFailure).toHaveBeenCalledWith(
          realm,
          '203.0.113.9',
        );
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — per-IP lockout
    // -----------------------------------------------------------------------

    describe('blocked IP', () => {
      it('refuses with the generic answer before looking at the account or password', async () => {
        bruteForce.checkIpLocked.mockResolvedValue({
          locked: true,
          lockedUntil: new Date(Date.now() + 60_000),
        });
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.verifyPassword.mockResolvedValue(true);

        await expect(
          service.validateCredentials(
            realm,
            'testuser',
            'correct-password',
            '203.0.113.9',
          ),
        ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));

        expect(bruteForce.checkIpLocked).toHaveBeenCalledWith(
          realm,
          '203.0.113.9',
        );
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
        expect(crypto.verifyPassword).not.toHaveBeenCalled();
        // The account itself is neither counted nor locked.
        expect(bruteForce.recordFailure).not.toHaveBeenCalled();
        expect(bruteForce.recordIpFailure).not.toHaveBeenCalled();
      });
    });

    // -----------------------------------------------------------------------
    // The lockout checks a passkey sign-in shares with the password sign-in
    // -----------------------------------------------------------------------

    describe('assertIpNotLocked / assertAccountNotLocked', () => {
      it('refuses a blocked IP with the generic answer', async () => {
        bruteForce.checkIpLocked.mockResolvedValue({ locked: true });
        await expect(
          service.assertIpNotLocked(realm, '203.0.113.9'),
        ).rejects.toThrow(new UnauthorizedException('Invalid credentials'));
        expect(bruteForce.checkIpLocked).toHaveBeenCalledWith(
          realm,
          '203.0.113.9',
        );
      });

      it('lets an IP that is not blocked through', async () => {
        await expect(
          service.assertIpNotLocked(realm, '203.0.113.9'),
        ).resolves.toBeUndefined();
      });

      it('refuses a locked account with the answer the password sign-in gives', () => {
        bruteForce.checkLocked.mockReturnValue({ locked: true });
        expect(() => service.assertAccountNotLocked(realm, dbUser)).toThrow(
          new UnauthorizedException(
            'Account is temporarily locked. Please try again later.',
          ),
        );
        expect(bruteForce.checkLocked).toHaveBeenCalledWith(realm, dbUser);
      });

      it('lets an account that is not locked through', () => {
        expect(() =>
          service.assertAccountNotLocked(realm, dbUser),
        ).not.toThrow();
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — user with no passwordHash (non-federated)
    // -----------------------------------------------------------------------

    describe('user with no passwordHash and no federationLink', () => {
      it('should throw UnauthorizedException when user has no password hash', async () => {
        prisma.user.findUnique.mockResolvedValue({
          ...dbUser,
          passwordHash: null,
        });

        await expect(
          service.validateCredentials(realm, 'testuser', 'any-password'),
        ).rejects.toThrow(UnauthorizedException);
      });
    });

    // -----------------------------------------------------------------------
    // validateCredentials — federation user without federation service
    // -----------------------------------------------------------------------

    describe('federation user without federation service injected', () => {
      it('should fall through to local password check if federation service is missing', async () => {
        const serviceNoFed = new LoginService(
          prisma as any,
          crypto as any,
          bruteForce as any,
          passwordsBackedBy(crypto) as any,
          undefined,
        );

        // User has federationLink but the service has no federation provider
        // Since user.federationLink && this.federationService is false,
        // it falls to the local check (user.enabled && user.passwordHash)
        const fedUserWithPassword = {
          ...federatedUser,
          passwordHash: '$argon2id$hashed',
          enabled: true,
        };
        prisma.user.findUnique.mockResolvedValue(fedUserWithPassword);
        crypto.verifyPassword.mockResolvedValue(true);

        const result = await serviceNoFed.validateCredentials(
          realm,
          'ldapuser',
          'password',
        );

        expect(result).toEqual(fedUserWithPassword);
      });
    });
  });

  // -----------------------------------------------------------------------
  // createLoginSession
  // -----------------------------------------------------------------------

  describe('createLoginSession', () => {
    it('should return the raw token', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });

      const token = await service.createLoginSession(realm, dbUser);

      expect(token).toBe(FAKE_TOKEN_RAW);
    });

    it('should generate a 32-byte secret for the token', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });

      await service.createLoginSession(realm, dbUser);

      expect(crypto.generateSecret).toHaveBeenCalledWith(32);
    });

    it('should hash the token before storing it', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });

      await service.createLoginSession(realm, dbUser);

      expect(crypto.sha256).toHaveBeenCalledWith(FAKE_TOKEN_RAW);
    });

    it('should persist the session with correct data', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });

      await service.createLoginSession(
        realm,
        dbUser,
        '192.168.1.1',
        'Mozilla/5.0',
      );

      expect(prisma.loginSession.create).toHaveBeenCalledWith({
        select: { id: true, createdAt: true },
        data: expect.objectContaining({
          userId: dbUser.id,
          realmId: realm.id,
          tokenHash: FAKE_TOKEN_HASH,
          ipAddress: '192.168.1.1',
          userAgent: 'Mozilla/5.0',
        }),
      });
    });

    it('creates the session at the sign-in auth_time, for silent SSO', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });
      const authTime = new Date('2026-12-11T10:00:00.999Z');

      await service.createLoginSession(
        realm,
        dbUser,
        undefined,
        undefined,
        undefined,
        { authTime },
      );

      expect(prisma.loginSession.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ createdAt: authTime }),
        }),
      );
    });

    it('records how the session was established', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });

      await service.createLoginSession(
        realm,
        dbUser,
        undefined,
        undefined,
        undefined,
        { acr: 'urn:idenplane:acr:mfa', amr: ['pwd', 'otp'] },
      );

      expect(prisma.loginSession.create).toHaveBeenCalledWith({
        select: { id: true, createdAt: true },
        data: expect.objectContaining({
          satisfiedAcr: 'urn:idenplane:acr:mfa',
          amr: ['pwd', 'otp'],
        }),
      });
    });

    it('should set expiresAt based on realm.refreshTokenLifespan', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });

      const before = Date.now();
      await service.createLoginSession(realm, dbUser);
      const after = Date.now();

      const createCall = prisma.loginSession.create.mock.calls[0][0];
      const expiresAt = createCall.data.expiresAt as Date;

      const expectedMin = before + realm.refreshTokenLifespan * 1000;
      const expectedMax = after + realm.refreshTokenLifespan * 1000;

      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(expectedMin);
      expect(expiresAt.getTime()).toBeLessThanOrEqual(expectedMax);
    });

    describe('with "remember me"', () => {
      const rmRealm = {
        ...realm,
        refreshTokenLifespan: 1800,
        ssoSessionMaxLifespanRememberMe: 2592000,
      } as Realm;

      const create = async (r: Realm, rememberMe?: boolean) => {
        prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });
        const before = Date.now();
        await service.createLoginSession(
          r,
          dbUser,
          undefined,
          undefined,
          undefined,
          {},
          rememberMe === undefined ? undefined : { rememberMe },
        );
        const data = prisma.loginSession.create.mock.calls.at(-1)[0].data;
        const seconds = Math.round(
          ((data.expiresAt as Date).getTime() - before) / 1000,
        );
        return { rememberMe: data.rememberMe as boolean, seconds };
      };

      it('gives a remembered session the remember-me lifespan', async () => {
        await expect(create(rmRealm, true)).resolves.toEqual({
          rememberMe: true,
          seconds: 2592000,
        });
      });

      it('gives a session without it the refresh token lifespan', async () => {
        await expect(create(rmRealm, false)).resolves.toEqual({
          rememberMe: false,
          seconds: 1800,
        });
        await expect(create(rmRealm)).resolves.toEqual({
          rememberMe: false,
          seconds: 1800,
        });
      });

      it('remembers nothing where the realm sets the lifespan to 0', async () => {
        await expect(
          create({ ...rmRealm, ssoSessionMaxLifespanRememberMe: 0 }, true),
        ).resolves.toEqual({ rememberMe: false, seconds: 1800 });
      });

      it('never gives a remembered session less than a normal one', async () => {
        await expect(
          create(
            {
              ...rmRealm,
              refreshTokenLifespan: 36000,
              ssoSessionMaxLifespanRememberMe: 3600,
            },
            true,
          ),
        ).resolves.toEqual({ rememberMe: true, seconds: 36000 });
      });
    });

    it('should allow undefined ip and userAgent', async () => {
      prisma.loginSession.create.mockResolvedValue({ id: 'session-1' });

      await service.createLoginSession(realm, dbUser);

      expect(prisma.loginSession.create).toHaveBeenCalledWith({
        select: { id: true, createdAt: true },
        data: expect.objectContaining({
          ipAddress: undefined,
          userAgent: undefined,
        }),
      });
    });
  });

  // -----------------------------------------------------------------------
  // validateLoginSession
  // -----------------------------------------------------------------------

  describe('validateLoginSession', () => {
    const validSession = {
      id: 'session-1',
      userId: dbUser.id,
      realmId: realm.id,
      tokenHash: FAKE_TOKEN_HASH,
      ipAddress: '127.0.0.1',
      userAgent: 'test-agent',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600_000), // 1 hour from now
      user: { ...dbUser },
    };

    it('should return the user for a valid session', async () => {
      prisma.loginSession.findUnique.mockResolvedValue(validSession);

      const result = await service.validateLoginSession(
        realm,
        'raw-session-token',
      );

      expect(result).toEqual(dbUser);
    });

    it('binds a pending step-up to the same live session and user', async () => {
      prisma.loginSession.findUnique.mockResolvedValue(validSession);
      const check = (id: string, userId: string) =>
        service.validateStepUpSession(realm, 'raw-session-token', id, userId);
      await expect(check(validSession.id, dbUser.id)).resolves.toEqual(
        validSession,
      );
      await expect(check('other-session', dbUser.id)).resolves.toBeNull();
      await expect(check(validSession.id, 'other-user')).resolves.toBeNull();
      prisma.loginSession.findUnique.mockResolvedValue(null);
      await expect(check(validSession.id, dbUser.id)).resolves.toBeNull();
    });

    it('should hash the session token before lookup', async () => {
      prisma.loginSession.findUnique.mockResolvedValue(validSession);

      await service.validateLoginSession(realm, 'raw-session-token');

      expect(crypto.sha256).toHaveBeenCalledWith('raw-session-token');
      expect(prisma.loginSession.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: FAKE_TOKEN_HASH },
        include: { user: true },
      });
    });

    it('should return null when session does not exist', async () => {
      prisma.loginSession.findUnique.mockResolvedValue(null);

      const result = await service.validateLoginSession(
        realm,
        'nonexistent-token',
      );

      expect(result).toBeNull();
    });

    it('should return null when session belongs to a different realm', async () => {
      prisma.loginSession.findUnique.mockResolvedValue({
        ...validSession,
        realmId: 'different-realm-id',
      });

      const result = await service.validateLoginSession(
        realm,
        'raw-session-token',
      );

      expect(result).toBeNull();
    });

    it('should return null when session is expired', async () => {
      prisma.loginSession.findUnique.mockResolvedValue({
        ...validSession,
        expiresAt: new Date(Date.now() - 1000), // expired
      });

      const result = await service.validateLoginSession(
        realm,
        'raw-session-token',
      );

      expect(result).toBeNull();
    });

    it('should return null when the session user is disabled', async () => {
      prisma.loginSession.findUnique.mockResolvedValue({
        ...validSession,
        user: { ...dbUser, enabled: false },
      });

      const result = await service.validateLoginSession(
        realm,
        'raw-session-token',
      );

      expect(result).toBeNull();
    });

    describe('the SSO idle timeout', () => {
      const idleRealm = { ...realm, ssoSessionIdleTimeout: 1800 } as Realm;
      const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

      it('ends a session unused for longer than the idle timeout', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          lastActivityAt: minutesAgo(31),
        });

        await expect(
          service.validateLoginSession(idleRealm, 'raw-session-token'),
        ).resolves.toBeNull();
        // Deleted at once, so raising the timeout cannot revive it.
        expect(prisma.loginSession.deleteMany).toHaveBeenCalledWith({
          where: { id: 'session-1' },
        });
        expect(prisma.loginSession.updateMany).not.toHaveBeenCalled();
      });

      it('keeps a session used within the idle timeout', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          lastActivityAt: minutesAgo(29),
        });

        await expect(
          service.validateLoginSession(idleRealm, 'raw-session-token'),
        ).resolves.toEqual(dbUser);
        expect(prisma.loginSession.deleteMany).not.toHaveBeenCalled();
      });

      it('ignores idleness while the timeout is off', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          lastActivityAt: minutesAgo(600),
        });

        await expect(
          service.validateLoginSession(
            { ...realm, ssoSessionIdleTimeout: 0 } as Realm,
            'raw-session-token',
          ),
        ).resolves.toEqual(dbUser);
      });

      it("judges a remembered session by the realm's remember-me idle timeout", async () => {
        const rmRealm = {
          ...idleRealm,
          ssoSessionIdleTimeoutRememberMe: 86400,
        } as Realm;

        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          rememberMe: true,
          lastActivityAt: minutesAgo(60),
        });
        await expect(
          service.validateLoginSession(rmRealm, 'raw-session-token'),
        ).resolves.toEqual(dbUser);

        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          rememberMe: false,
          lastActivityAt: minutesAgo(60),
        });
        await expect(
          service.validateLoginSession(rmRealm, 'raw-session-token'),
        ).resolves.toBeNull();

        // 0: a remembered session goes by the realm's idle timeout.
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          rememberMe: true,
          lastActivityAt: minutesAgo(60),
        });
        await expect(
          service.validateLoginSession(
            { ...idleRealm, ssoSessionIdleTimeoutRememberMe: 0 } as Realm,
            'raw-session-token',
          ),
        ).resolves.toBeNull();
      });

      it('records the use, at most once a minute, with a conditional write', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          lastActivityAt: minutesAgo(5),
        });

        await service.validateLoginSession(idleRealm, 'raw-session-token');

        expect(prisma.loginSession.updateMany).toHaveBeenCalledTimes(1);
        const call = prisma.loginSession.updateMany.mock.calls[0][0];
        expect(call.where.id).toBe('session-1');
        // Only a row whose stored time is still old is written: of several
        // concurrent requests, one writes.
        expect(call.where.lastActivityAt.lt.getTime()).toBeGreaterThan(
          Date.now() - 61_000,
        );
        expect(call.data.lastActivityAt).toBeInstanceOf(Date);
      });

      it('writes nothing while the recorded use is recent', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          lastActivityAt: new Date(Date.now() - 10_000),
        });

        await service.validateLoginSession(idleRealm, 'raw-session-token');

        expect(prisma.loginSession.updateMany).not.toHaveBeenCalled();
      });

      it('records the use even while the timeout is off', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          lastActivityAt: minutesAgo(5),
        });

        await service.validateLoginSession(realm, 'raw-session-token');

        expect(prisma.loginSession.updateMany).toHaveBeenCalledTimes(1);
      });

      it('records nothing for a session it refuses', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          lastActivityAt: minutesAgo(5),
          user: { ...dbUser, enabled: false },
        });

        await service.validateLoginSession(idleRealm, 'raw-session-token');

        expect(prisma.loginSession.updateMany).not.toHaveBeenCalled();
      });

      it('leaves idle sessions out of the per-user cap', async () => {
        prisma.loginSession.create.mockResolvedValue({
          id: 'session-new',
          createdAt: new Date(),
        });
        prisma.loginSession.findMany.mockResolvedValue([]);

        await service.createLoginSession(
          { ...idleRealm, maxSessionsPerUser: 2 } as Realm,
          dbUser,
        );

        const where = prisma.loginSession.findMany.mock.calls[0][0].where;
        expect(where.lastActivityAt.gte.getTime()).toBeLessThanOrEqual(
          Date.now() - 1800_000,
        );
        expect(where.lastActivityAt.gte.getTime()).toBeGreaterThan(
          Date.now() - 1801_000,
        );
      });
    });

    // A realm that requires MFA only accepts sessions with a second factor
    // behind them — this is what keeps a password-only session (made before
    // enrolment, before this check existed, or before the realm turned MFA on)
    // from being used for silent SSO, SAML or the account pages.
    describe('in a realm that requires MFA', () => {
      const mfaRealm = { ...realm, mfaRequired: true } as typeof realm;

      beforeEach(() => {
        (prisma as any).stepUpRecord = { findMany: jest.fn() };
      });

      it('rejects a password-only session', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          satisfiedAcr: 'urn:idenplane:acr:password',
        });
        (prisma as any).stepUpRecord.findMany.mockResolvedValue([]);

        await expect(
          service.validateLoginSession(mfaRealm, 'raw-session-token'),
        ).resolves.toBeNull();
      });

      it('accepts the live first factor only for authorization and its bound step-up', async () => {
        const session = {
          ...validSession,
          satisfiedAcr: 'urn:idenplane:acr:password',
        };
        prisma.loginSession.findUnique.mockResolvedValue(session);
        await expect(
          service.sessionForAuthorization(mfaRealm, 'raw-session-token'),
        ).resolves.toEqual(session);
        const check = () =>
          service.validateStepUpSession(
            mfaRealm,
            'raw-session-token',
            session.id,
            session.userId,
          );
        await expect(check()).resolves.toEqual(session);
        prisma.loginSession.findUnique.mockResolvedValue({
          ...session,
          expiresAt: new Date(Date.now() - 1),
        });
        await expect(check()).resolves.toBeNull();
      });

      it('rejects a session with no recorded level (created before it was tracked)', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          satisfiedAcr: null,
        });
        (prisma as any).stepUpRecord.findMany.mockResolvedValue([]);

        await expect(
          service.validateLoginSession(mfaRealm, 'raw-session-token'),
        ).resolves.toBeNull();
      });

      it.each(['urn:idenplane:acr:mfa', 'urn:idenplane:acr:webauthn'])(
        'accepts a session established at %s without a step-up lookup',
        async (acr) => {
          prisma.loginSession.findUnique.mockResolvedValue({
            ...validSession,
            satisfiedAcr: acr,
          });

          await expect(
            service.validateLoginSession(mfaRealm, 'raw-session-token'),
          ).resolves.toEqual(dbUser);
          expect((prisma as any).stepUpRecord.findMany).not.toHaveBeenCalled();
        },
      );

      it('accepts a password session that an active MFA step-up has raised', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          satisfiedAcr: 'urn:idenplane:acr:password',
        });
        (prisma as any).stepUpRecord.findMany.mockResolvedValue([
          { acrLevel: 'urn:idenplane:acr:mfa' },
        ]);

        await expect(
          service.validateLoginSession(mfaRealm, 'raw-session-token'),
        ).resolves.toEqual(dbUser);
        expect((prisma as any).stepUpRecord.findMany).toHaveBeenCalledWith({
          where: {
            sessionId: 'session-1',
            expiresAt: { gt: expect.any(Date) },
          },
          select: { acrLevel: true },
        });
      });
    });

    it('stops accepting a password session after the managers group requires MFA', async () => {
      prisma.loginSession.findUnique.mockResolvedValue({
        ...validSession,
        satisfiedAcr: 'urn:idenplane:acr:password',
      });
      prisma.userGroup.findMany.mockResolvedValue([{ groupId: 'managers' }]);
      prisma.group.findMany.mockResolvedValue([
        { parentId: null, groupRoles: [] },
      ]);
      prisma.group.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'managers' });
      Object.assign(prisma, {
        stepUpRecord: { findMany: jest.fn().mockResolvedValue([]) },
      });
      await expect(
        service.validateLoginSession(realm, 'raw-session-token'),
      ).resolves.toEqual(dbUser);
      await expect(
        service.validateLoginSession(realm, 'raw-session-token'),
      ).resolves.toBeNull();
    });

    // An organization with requireMfa holds its members to the same rule.
    describe('for a member of an organization that requires MFA', () => {
      beforeEach(() => {
        (prisma as any).stepUpRecord = {
          findMany: jest.fn().mockResolvedValue([]),
        };
      });

      it('rejects a password-only session', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          satisfiedAcr: 'urn:idenplane:acr:password',
        });
        prisma.organizationMember.count.mockResolvedValue(1);

        await expect(
          service.validateLoginSession(realm, 'raw-session-token'),
        ).resolves.toBeNull();
        expect(prisma.organizationMember.count).toHaveBeenCalledWith({
          where: {
            userId: validSession.userId,
            organization: {
              realmId: realm.id,
              enabled: true,
              requireMfa: true,
            },
          },
        });
      });

      it('accepts a password-only session of a user in no such organization', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          satisfiedAcr: 'urn:idenplane:acr:password',
        });
        prisma.organizationMember.count.mockResolvedValue(0);

        await expect(
          service.validateLoginSession(realm, 'raw-session-token'),
        ).resolves.toEqual(dbUser);
      });

      it('does not look up organizations for an MFA-level session', async () => {
        prisma.loginSession.findUnique.mockResolvedValue({
          ...validSession,
          satisfiedAcr: 'urn:idenplane:acr:mfa',
        });

        await expect(
          service.validateLoginSession(realm, 'raw-session-token'),
        ).resolves.toEqual(dbUser);
        expect(prisma.organizationMember.count).not.toHaveBeenCalled();
      });
    });
  });

  // -----------------------------------------------------------------------
  // findUserById
  // -----------------------------------------------------------------------

  describe('findUserById', () => {
    it('should return the user when found', async () => {
      prisma.user.findUnique.mockResolvedValue(dbUser);

      const result = await service.findUserById('user-1');

      expect(result).toEqual(dbUser);
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'user-1' },
      });
    });

    it('should return null when user is not found', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      const result = await service.findUserById('nonexistent-id');

      expect(result).toBeNull();
    });
  });
});
