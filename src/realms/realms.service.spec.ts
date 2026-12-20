import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

// Mock JwkService module to avoid importing jose (ESM-only)
jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

import { RealmsService } from './realms.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { SmsProviderType } from '../sms/dto/sms-config.dto.js';
import { SECRET_PLACEHOLDER } from './realm-secrets.util.js';
import { NEW_REALM_SECURITY_DEFAULTS } from './realm-security-defaults.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';

function createMockCacheService() {
  return {
    getCachedClientConfig: jest.fn().mockResolvedValue(null),
    cacheClientConfig: jest.fn().mockResolvedValue(undefined),
    invalidateClientCache: jest.fn().mockResolvedValue(undefined),
    getCachedRealmConfig: jest.fn().mockResolvedValue(null),
    cacheRealmConfig: jest.fn().mockResolvedValue(undefined),
    invalidateRealmCache: jest.fn().mockResolvedValue(undefined),
    getCachedRealmByName: jest.fn().mockResolvedValue(null),
    cacheRealmByName: jest.fn().mockResolvedValue(undefined),
    getCachedJWKS: jest.fn().mockResolvedValue(null),
    cacheJWKS: jest.fn().mockResolvedValue(undefined),
  };
}

function createMockThemeService() {
  return {
    getAvailableThemes: jest.fn().mockReturnValue([]),
    getTheme: jest.fn().mockReturnValue(null),
  };
}

describe('RealmsService', () => {
  let service: RealmsService;
  let prisma: MockPrismaService;
  let jwkService: { generateRsaKeyPair: jest.Mock; generateKeyPair: jest.Mock };
  let cacheService: ReturnType<typeof createMockCacheService>;
  let themeService: ReturnType<typeof createMockThemeService>;

  const mockRealm = {
    id: 'realm-1',
    name: 'test-realm',
    displayName: 'Test Realm',
    enabled: true,
    accessTokenLifespan: 300,
    refreshTokenLifespan: 1800,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockKeyPair = {
    kid: 'kid-1',
    algorithm: 'RS256' as const,
    publicKeyPem: '-----BEGIN PUBLIC KEY-----\nfake\n-----END PUBLIC KEY-----',
    privateKeyPem:
      '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----',
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    jwkService = {
      generateRsaKeyPair: jest.fn(),
      generateKeyPair: jest.fn(),
    };
    cacheService = createMockCacheService();
    themeService = createMockThemeService();
    const scopeSeedService = {
      seedDefaultScopes: jest.fn().mockResolvedValue(undefined),
      getDefaultScopeNames: jest
        .fn()
        .mockReturnValue(['openid', 'profile', 'email', 'roles']),
      getOptionalScopeNames: jest
        .fn()
        .mockReturnValue(['web-origins', 'offline_access']),
    };
    service = new RealmsService(
      prisma as any,
      jwkService as any,
      scopeSeedService as any,
      themeService as any,
      cacheService as any,
      new CryptoService(),
    );
  });

  describe('create', () => {
    it('persists event retention and a zero deletion grace period', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockResolvedValue(mockRealm);
      const settings = {
        loginEventRetentionDays: 17,
        adminEventRetentionDays: 37,
        deletionGracePeriodDays: 0,
      };

      await service.create({ name: 'test-realm', ...settings });

      expect(prisma.realm.create).toHaveBeenCalledWith({
        data: expect.objectContaining(settings),
      });
    });

    it('honours explicitly disabled SCIM provisioning options', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockResolvedValue(mockRealm);
      const settings = {
        scimUserAutocreate: false,
        scimGroupSyncEnabled: false,
      };

      await service.create({ name: 'test-realm', ...settings });

      expect(prisma.realm.create).toHaveBeenCalledWith({
        data: expect.objectContaining(settings),
      });
    });

    it('gives a realm created with ES256 as its default a key of it besides RS256', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      jwkService.generateKeyPair.mockResolvedValue({
        ...mockKeyPair,
        kid: 'kid-ec',
        algorithm: 'ES256',
      });
      prisma.realm.create.mockResolvedValue(mockRealm);
      await service.create({ name: 'ec-realm', defaultSigningAlg: 'ES256' });
      expect(jwkService.generateKeyPair).toHaveBeenCalledWith('ES256');
      const data = prisma.realm.create.mock.calls[0][0].data as {
        defaultSigningAlg: string;
        signingKeys: { create: { algorithm: string }[] };
      };
      expect(data.defaultSigningAlg).toBe('ES256');
      expect(data.signingKeys.create.map((k) => k.algorithm)).toEqual([
        'RS256',
        'ES256',
      ]);
    });

    it('should create a realm with a signing key', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockResolvedValue(mockRealm);

      const result = await service.create({
        name: 'test-realm',
        displayName: 'Test Realm',
      });

      expect(result).toEqual(mockRealm);
      expect(jwkService.generateRsaKeyPair).toHaveBeenCalled();
      expect(prisma.realm.create).toHaveBeenCalledWith({
        data: {
          name: 'test-realm',
          displayName: 'Test Realm',
          enabled: undefined,
          accessTokenLifespan: undefined,
          refreshTokenLifespan: undefined,
          // Brute-force protection, audit events and scheduled key
          // rotation on by default.
          ...NEW_REALM_SECURITY_DEFAULTS,
          signingKeyPrePublishHours: 24,
          signingKeyRetainDays: 0,
          // No CAPTCHA provider, so no CAPTCHA on sign-in.
          captchaOnLogin: false,
          defaultSigningAlg: 'RS256',
          signingKeys: {
            create: [
              {
                kid: 'kid-1',
                algorithm: 'RS256',
                publicKey: mockKeyPair.publicKeyPem,
                // Encrypted at rest.
                privateKey: expect.not.stringContaining('PRIVATE KEY'),
              },
            ],
          },
        },
      });
      const stored = (
        prisma.realm.create.mock.calls[0][0] as {
          data: { signingKeys: { create: { privateKey: string }[] } };
        }
      ).data.signingKeys.create[0]!.privateKey;
      expect(new CryptoService().decrypt(stored)).toBe(
        mockKeyPair.privateKeyPem,
      );
    });

    it('a new realm rotates its signing key every 90 days unless told otherwise', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockResolvedValue(mockRealm);
      await service.create({ name: 'a' });
      expect(prisma.realm.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({
          signingKeyRotationDays: 90,
          signingKeyPrePublishHours: 24,
          signingKeyRetainDays: 0,
        }),
      });
      await service.create({ name: 'b', signingKeyRotationDays: 0 });
      expect(prisma.realm.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ signingKeyRotationDays: 0 }),
      });
      await expect(
        service.create({
          name: 'c',
          signingKeyRotationDays: 1,
          signingKeyPrePublishHours: 24,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('creates a new realm with brute-force protection on and temporary lockout only', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockResolvedValue(mockRealm);

      await service.create({ name: 'demo-realm' });

      const data = (
        prisma.realm.create.mock.calls[0][0] as {
          data: Record<string, unknown>;
        }
      ).data;
      expect(data).toMatchObject({
        bruteForceEnabled: true,
        maxLoginFailures: 10,
        lockoutDuration: 300,
        failureResetTime: 900,
        permanentLockoutAfter: 0,
        eventsEnabled: true,
        adminEventsEnabled: true,
      });
    });

    it('keeps an explicit opt-out of brute-force protection', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockResolvedValue(mockRealm);

      await service.create({
        name: 'demo-realm',
        bruteForceEnabled: false,
        maxLoginFailures: 3,
      });

      expect(prisma.realm.create.mock.calls[0][0]).toMatchObject({
        data: { bruteForceEnabled: false, maxLoginFailures: 3 },
      });
    });

    it('should throw ConflictException when realm name already exists', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);

      await expect(service.create({ name: 'test-realm' })).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('secret encryption', () => {
    const crypto = new CryptoService();

    beforeEach(() => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );
    });

    it('should encrypt smtpPassword, recaptchaSecretKey, and hcaptchaSecretKey on create', async () => {
      await service.create({
        name: 'test-realm',
        smtpPassword: 'plain-smtp-pass',
        recaptchaSecretKey: 'plain-recaptcha-secret',
        hcaptchaSecretKey: 'plain-hcaptcha-secret',
      });

      const { data } = prisma.realm.create.mock.calls[0][0];
      expect(data.smtpPassword).not.toBe('plain-smtp-pass');
      expect(crypto.decrypt(data.smtpPassword)).toBe('plain-smtp-pass');
      expect(data.recaptchaSecretKey).not.toBe('plain-recaptcha-secret');
      expect(crypto.decrypt(data.recaptchaSecretKey)).toBe(
        'plain-recaptcha-secret',
      );
      expect(data.hcaptchaSecretKey).not.toBe('plain-hcaptcha-secret');
      expect(crypto.decrypt(data.hcaptchaSecretKey)).toBe(
        'plain-hcaptcha-secret',
      );
    });

    it('should encrypt nested emailProviderConfig secrets but not the from/domain/region fields', async () => {
      await service.create({
        name: 'test-realm',
        emailProviderConfig: {
          resend: { apiKey: 're_plain', from: 'hello@example.com' },
          postmark: { serverToken: 'tok_plain', from: 'hello@example.com' },
        },
      });

      const { data } = prisma.realm.create.mock.calls[0][0];
      const config = data.emailProviderConfig as any;
      expect(config.resend.apiKey).not.toBe('re_plain');
      expect(crypto.decrypt(config.resend.apiKey)).toBe('re_plain');
      expect(config.resend.from).toBe('hello@example.com');
      expect(config.postmark.serverToken).not.toBe('tok_plain');
      expect(crypto.decrypt(config.postmark.serverToken)).toBe('tok_plain');
      expect(config.postmark.from).toBe('hello@example.com');
    });

    it('should not double-encrypt a smtpPassword that round-trips through update unchanged', async () => {
      const encryptedOnce = crypto.encrypt('plain-smtp-pass');
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        smtpPassword: encryptedOnce,
      });
      prisma.realm.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );

      await service.update('test-realm', { smtpPassword: encryptedOnce });

      const { data } = prisma.realm.update.mock.calls[0][0];
      expect(data.smtpPassword).toBe(encryptedOnce);
      expect(crypto.decrypt(data.smtpPassword)).toBe('plain-smtp-pass');
    });

    it('should not touch smtpPassword on update when the redacted placeholder is sent back', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.realm.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );

      await service.update('test-realm', { smtpPassword: '••••••' });

      const { data } = prisma.realm.update.mock.calls[0][0];
      expect(data.smtpPassword).toBeUndefined();
    });

    it('should persist the SMS settings and encrypt the provider credentials', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.realm.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );

      await service.update('test-realm', {
        smsMfaEnabled: true,
        smsProvider: SmsProviderType.TWILIO,
        smsFrom: '+15550001111',
        smsProviderConfig: {
          twilioAccountSid: 'AC123',
          twilioAuthToken: 'tw-secret',
        },
        otpLength: 8,
        otpExpirySeconds: 120,
        smsMaxRequestsPerUser: 5,
        smsRateLimitWindow: 600,
      });

      const { data } = prisma.realm.update.mock.calls[0][0];
      expect(data).toMatchObject({
        smsMfaEnabled: true,
        smsProvider: 'twilio',
        smsFrom: '+15550001111',
        otpLength: 8,
        otpExpirySeconds: 120,
        smsMaxRequestsPerUser: 5,
        smsRateLimitWindow: 600,
      });
      expect(data.smsProviderConfig.twilioAccountSid).toBe('AC123');
      expect(data.smsProviderConfig.twilioAuthToken).not.toBe('tw-secret');
      expect(crypto.decrypt(data.smsProviderConfig.twilioAuthToken)).toBe(
        'tw-secret',
      );
    });

    it('should keep the stored SMS secret when the placeholder is sent back', async () => {
      const stored = crypto.encrypt('tw-secret');
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        smsProviderConfig: {
          twilioAccountSid: 'AC123',
          twilioAuthToken: stored,
        },
      });
      prisma.realm.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );

      const result = await service.update('test-realm', {
        smsProviderConfig: {
          twilioAccountSid: 'AC999',
          twilioAuthToken: SECRET_PLACEHOLDER,
        },
      });

      const { data } = prisma.realm.update.mock.calls[0][0];
      expect(data.smsProviderConfig).toEqual({
        twilioAccountSid: 'AC999',
        twilioAuthToken: stored,
      });
      // ...and the response never carries the ciphertext
      expect((result as any).smsProviderConfig.twilioAuthToken).toBe(
        SECRET_PLACEHOLDER,
      );
    });

    it('should not return stored secrets in the delete response', async () => {
      const row = {
        ...mockRealm,
        smtpPassword: crypto.encrypt('smtp'),
        smsProviderConfig: { twilioAuthToken: crypto.encrypt('tw-secret') },
      };
      prisma.realm.findUnique.mockResolvedValue(row);
      prisma.realm.delete.mockResolvedValue(row);

      const deleted = (await service.remove('test-realm')) as any;

      expect(deleted.smtpPassword).toBe(SECRET_PLACEHOLDER);
      expect(deleted.smsProviderConfig.twilioAuthToken).toBe(
        SECRET_PLACEHOLDER,
      );
    });

    it('should return the CAPTCHA secret keys as the placeholder, never as ciphertext', async () => {
      cacheService.getCachedRealmByName.mockResolvedValue(null);
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        recaptchaSiteKey: 'rc-site',
        recaptchaSecretKey: crypto.encryptSecret('rc-secret'),
        hcaptchaSiteKey: null,
        hcaptchaSecretKey: null,
      });

      const realm = (await service.findByName('test-realm')) as any;

      expect(realm.recaptchaSecretKey).toBe(SECRET_PLACEHOLDER);
      expect(realm.recaptchaSiteKey).toBe('rc-site');
      // Nothing stored: nothing to hide.
      expect(realm.hcaptchaSecretKey).toBeNull();
    });

    it('should keep the stored CAPTCHA secret when the placeholder is sent back', async () => {
      const stored = crypto.encryptSecret('hc-secret');
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        captchaEnabled: true,
        captchaProvider: 'hcaptcha',
        hcaptchaSiteKey: 'hc-site',
        hcaptchaSecretKey: stored,
        recaptchaSiteKey: null,
        recaptchaSecretKey: null,
        captchaScoreThreshold: 0.5,
      });
      // Like Prisma, an undefined field in `data` leaves the stored value.
      prisma.realm.update.mockImplementation(({ data }: any) =>
        Promise.resolve({
          ...mockRealm,
          hcaptchaSecretKey: stored,
          ...Object.fromEntries(
            Object.entries(data).filter(([, v]) => v !== undefined),
          ),
        }),
      );

      const result = (await service.update('test-realm', {
        captchaEnabled: true,
        captchaProvider: 'hcaptcha',
        hcaptchaSiteKey: 'hc-site',
        hcaptchaSecretKey: SECRET_PLACEHOLDER,
        recaptchaSecretKey: SECRET_PLACEHOLDER,
      })) as any;

      const { data } = prisma.realm.update.mock.calls[0][0];
      expect(data.hcaptchaSecretKey).toBeUndefined();
      expect(data.recaptchaSecretKey).toBeUndefined();
      expect(result.hcaptchaSecretKey).toBe(SECRET_PLACEHOLDER);
    });

    it('should not store the placeholder as a CAPTCHA secret on create', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );
      // With CAPTCHA on, a placeholder is no secret at all.
      await expect(
        service.create({
          name: 'test-realm',
          captchaEnabled: true,
          captchaProvider: 'recaptcha',
          recaptchaSiteKey: 'site',
          recaptchaSecretKey: SECRET_PLACEHOLDER,
        }),
      ).rejects.toThrow(/recaptchaSecretKey/);
      await service.create({
        name: 'test-realm',
        recaptchaSecretKey: SECRET_PLACEHOLDER,
      });
      const { data } = prisma.realm.create.mock.calls[0][0];
      expect(data.recaptchaSecretKey).toBeUndefined();
    });

    describe('CAPTCHA on sign-in and password reset', () => {
      const hcaptcha = {
        captchaProvider: 'hcaptcha',
        hcaptchaSiteKey: 'hc-site',
        hcaptchaSecretKey: 'hc-secret',
      };
      const created = () => prisma.realm.create.mock.calls[0][0].data;

      it('turns the sign-in CAPTCHA on for a new realm created with a complete provider', async () => {
        await service.create({ name: 'test-realm', ...hcaptcha });
        expect(created().captchaOnLogin).toBe(true);
        expect(created().captchaOnResetPassword).toBeUndefined();
      });

      it('leaves it off for a new realm without a complete provider', async () => {
        await service.create({
          name: 'test-realm',
          captchaProvider: 'hcaptcha',
          hcaptchaSiteKey: 'hc-site',
        });
        expect(created().captchaOnLogin).toBe(false);
      });

      it('keeps an explicit choice', async () => {
        await service.create({
          name: 'test-realm',
          ...hcaptcha,
          captchaOnLogin: false,
          captchaLoginAfterFailures: 5,
          captchaOnResetPassword: true,
        });
        expect(created()).toMatchObject({
          captchaOnLogin: false,
          captchaLoginAfterFailures: 5,
          captchaOnResetPassword: true,
        });
      });

      it.each(['captchaOnLogin', 'captchaOnResetPassword'] as const)(
        'refuses %s without a provider on create',
        async (field) => {
          await expect(
            service.create({ name: 'test-realm', [field]: true }),
          ).rejects.toThrow(/captchaProvider/);
        },
      );

      it.each(['captchaOnLogin', 'captchaOnResetPassword'] as const)(
        'refuses to turn %s on for a realm without a provider',
        async (field) => {
          prisma.realm.findUnique.mockResolvedValue({
            ...mockRealm,
            captchaEnabled: false,
            captchaOnLogin: false,
            captchaOnResetPassword: false,
            captchaProvider: null,
            recaptchaSiteKey: null,
            recaptchaSecretKey: null,
            hcaptchaSiteKey: null,
            hcaptchaSecretKey: null,
            captchaScoreThreshold: 0.5,
          });
          await expect(
            service.update('test-realm', { [field]: true }),
          ).rejects.toThrow(/captchaProvider/);
          expect(prisma.realm.update).not.toHaveBeenCalled();
        },
      );

      it('saves the sign-in CAPTCHA settings on update', async () => {
        prisma.realm.findUnique.mockResolvedValue({
          ...mockRealm,
          captchaEnabled: false,
          captchaOnLogin: false,
          captchaOnResetPassword: false,
          captchaProvider: 'hcaptcha',
          recaptchaSiteKey: null,
          recaptchaSecretKey: null,
          hcaptchaSiteKey: 'hc-site',
          hcaptchaSecretKey: crypto.encryptSecret('hc-secret'),
          captchaScoreThreshold: 0.5,
        });
        prisma.realm.update.mockResolvedValue(mockRealm);
        await service.update('test-realm', {
          captchaOnLogin: true,
          captchaLoginAfterFailures: 4,
          captchaOnResetPassword: true,
        });
        expect(prisma.realm.update.mock.calls[0][0].data).toMatchObject({
          captchaOnLogin: true,
          captchaLoginAfterFailures: 4,
          captchaOnResetPassword: true,
        });
      });
    });

    it('should never return SMS secrets from findByName', async () => {
      cacheService.getCachedRealmByName.mockResolvedValue(null);
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        smsProviderConfig: {
          twilioAccountSid: 'AC123',
          twilioAuthToken: crypto.encrypt('tw-secret'),
        },
      });

      const realm = (await service.findByName('test-realm')) as any;

      expect(realm.smsProviderConfig).toEqual({
        twilioAccountSid: 'AC123',
        twilioAuthToken: SECRET_PLACEHOLDER,
      });
    });

    it('should keep the stored email API key when the placeholder is sent back, and never return it', async () => {
      const stored = crypto.encrypt('SG.original');
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        emailProviderConfig: {
          sendgrid: { apiKey: stored, from: 'old@x.test' },
        },
      });
      prisma.realm.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );

      const result = (await service.update('test-realm', {
        emailProviderConfig: {
          sendgrid: { apiKey: SECRET_PLACEHOLDER, from: 'new@x.test' },
        },
      })) as any;

      const { data } = prisma.realm.update.mock.calls[0][0];
      expect(data.emailProviderConfig.sendgrid).toEqual({
        apiKey: stored,
        from: 'new@x.test',
      });
      expect(result.emailProviderConfig.sendgrid).toEqual({
        apiKey: SECRET_PLACEHOLDER,
        from: 'new@x.test',
      });
    });

    it('should never return email provider secrets from findByName', async () => {
      cacheService.getCachedRealmByName.mockResolvedValue(null);
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        emailProviderConfig: {
          postmark: { serverToken: crypto.encrypt('pm'), from: 'a@x.test' },
        },
      });

      const realm = (await service.findByName('test-realm')) as any;

      expect(realm.emailProviderConfig.postmark).toEqual({
        serverToken: SECRET_PLACEHOLDER,
        from: 'a@x.test',
      });
    });
  });

  describe('findAll', () => {
    it('should return all realms ordered by createdAt', async () => {
      const realms = [
        mockRealm,
        { ...mockRealm, id: 'realm-2', name: 'other' },
      ];
      prisma.realm.findMany.mockResolvedValue(realms);

      const result = await service.findAll();

      expect(result).toEqual(realms);
      expect(prisma.realm.findMany).toHaveBeenCalledWith({
        orderBy: { createdAt: 'asc' },
      });
    });

    it('should return an empty array when no realms exist', async () => {
      prisma.realm.findMany.mockResolvedValue([]);

      const result = await service.findAll();

      expect(result).toEqual([]);
    });
  });

  describe('findByName', () => {
    it('should return the realm when found', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);

      const result = await service.findByName('test-realm');

      expect(result).toEqual(mockRealm);
      expect(prisma.realm.findUnique).toHaveBeenCalledWith({
        where: { name: 'test-realm' },
      });
    });

    it('should throw NotFoundException when realm does not exist', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(service.findByName('nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('refuses a defaultSigningAlg the realm has no active key of', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      (prisma.realmSigningKey as any).count = jest.fn().mockResolvedValue(0);
      await expect(
        service.update('test-realm', { defaultSigningAlg: 'EdDSA' }),
      ).rejects.toThrow(/no active EdDSA signing key/);
      expect(prisma.realm.update).not.toHaveBeenCalled();
      (prisma.realmSigningKey as any).count.mockResolvedValue(1);
      prisma.realm.update.mockResolvedValue(mockRealm);
      await service.update('test-realm', { defaultSigningAlg: 'EdDSA' });
      expect(prisma.realm.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ defaultSigningAlg: 'EdDSA' }),
        }),
      );
    });

    it('should update and return the realm', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      const updatedRealm = { ...mockRealm, displayName: 'Updated Realm' };
      prisma.realm.update.mockResolvedValue(updatedRealm);

      const result = await service.update('test-realm', {
        displayName: 'Updated Realm',
      });

      expect(result).toEqual(updatedRealm);
      expect(prisma.realm.update).toHaveBeenCalledWith({
        where: { name: 'test-realm' },
        data: {
          displayName: 'Updated Realm',
          enabled: undefined,
          accessTokenLifespan: undefined,
          refreshTokenLifespan: undefined,
        },
      });
    });

    it('should throw NotFoundException when realm does not exist', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(
        service.update('nonexistent', { displayName: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('saves the signing key rotation settings, and refuses a pre-publish time as long as the period', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        signingKeyRotationDays: 0,
        signingKeyPrePublishHours: 24,
        signingKeyRetainDays: 0,
      });
      prisma.realm.update.mockResolvedValue(mockRealm);
      await service.update('test-realm', {
        signingKeyRotationDays: 30,
        signingKeyRetainDays: 45,
      });
      expect(prisma.realm.update).toHaveBeenCalledWith({
        where: { name: 'test-realm' },
        data: expect.objectContaining({
          signingKeyRotationDays: 30,
          signingKeyRetainDays: 45,
        }),
      });
      // 1 day = 24 hours: the key would have to be published before it is due.
      await expect(
        service.update('test-realm', { signingKeyRotationDays: 1 }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.update('test-realm', {
          signingKeyRotationDays: 2,
          signingKeyPrePublishHours: 48,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    // idenplane#1558: the flag was accepted nowhere, so it could never be saved.
    it('should persist the WebAuthn settings, including user verification', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.realm.update.mockResolvedValue(mockRealm);

      await service.update('test-realm', {
        webAuthnEnabled: true,
        webAuthnRpName: 'Homelab',
        webAuthnRpId: 'auth.example.com',
        webAuthnUserVerificationRequired: true,
      });

      const { data } = prisma.realm.update.mock.calls[0][0];
      expect(data).toMatchObject({
        webAuthnEnabled: true,
        webAuthnRpName: 'Homelab',
        webAuthnRpId: 'auth.example.com',
        webAuthnUserVerificationRequired: true,
      });
    });
  });

  describe('CAPTCHA settings validation', () => {
    const savedEnv = { ...process.env };
    beforeEach(() => {
      delete process.env['RECAPTCHA_SECRET_KEY'];
      delete process.env['HCAPTCHA_SECRET_KEY'];
      jwkService.generateRsaKeyPair.mockResolvedValue(mockKeyPair);
      prisma.realm.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );
      prisma.realm.update.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...mockRealm, ...data }),
      );
    });
    afterEach(() => {
      process.env = { ...savedEnv };
    });

    it('refuses to create a realm with CAPTCHA on and no provider', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      await expect(
        service.create({ name: 'test-realm', captchaEnabled: true }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.realm.create).not.toHaveBeenCalled();
    });

    it('refuses to create a realm with CAPTCHA on and no site key', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      await expect(
        service.create({
          name: 'test-realm',
          captchaEnabled: true,
          captchaProvider: 'hcaptcha',
          hcaptchaSecretKey: 'secret',
        }),
      ).rejects.toThrow(/hcaptchaSiteKey/);
    });

    it('refuses to create a realm with CAPTCHA on and no secret anywhere', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      await expect(
        service.create({
          name: 'test-realm',
          captchaEnabled: true,
          captchaProvider: 'recaptcha',
          recaptchaSiteKey: 'site',
          // The other provider's keys do not count.
          hcaptchaSiteKey: 'hc-site',
          hcaptchaSecretKey: 'hc-secret',
        }),
      ).rejects.toThrow(/recaptchaSecretKey/);
    });

    it('creates a realm with complete CAPTCHA settings, or with the env secret', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      await service.create({
        name: 'test-realm',
        captchaEnabled: true,
        captchaProvider: 'recaptcha',
        recaptchaSiteKey: 'site',
        recaptchaSecretKey: 'secret',
      });
      process.env['HCAPTCHA_SECRET_KEY'] = 'env-secret';
      await service.create({
        name: 'test-realm',
        captchaEnabled: true,
        captchaProvider: 'hcaptcha',
        hcaptchaSiteKey: 'site',
      });
      expect(prisma.realm.create).toHaveBeenCalledTimes(2);
    });

    it('accepts any CAPTCHA settings while CAPTCHA is off', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      await service.create({
        name: 'test-realm',
        captchaEnabled: false,
        captchaProvider: 'recaptcha',
        recaptchaSiteKey: '',
        recaptchaSecretKey: '',
      });
      expect(prisma.realm.create).toHaveBeenCalled();
    });

    it('validates an update against the stored settings it does not change', async () => {
      const crypto = new CryptoService();
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        captchaEnabled: false,
        captchaProvider: 'hcaptcha',
        hcaptchaSiteKey: 'stored-site',
        hcaptchaSecretKey: crypto.encryptSecret('stored-secret'),
        recaptchaSiteKey: null,
        recaptchaSecretKey: null,
        captchaScoreThreshold: 0.5,
      });
      // Turning it on with the stored keys is fine…
      await service.update('test-realm', { captchaEnabled: true });
      // …switching to a provider without keys is not…
      await expect(
        service.update('test-realm', {
          captchaEnabled: true,
          captchaProvider: 'recaptcha',
        }),
      ).rejects.toThrow(BadRequestException);
      // …nor is clearing the secret while turning it on.
      await expect(
        service.update('test-realm', {
          captchaEnabled: true,
          hcaptchaSecretKey: '',
        }),
      ).rejects.toThrow(/hcaptchaSecretKey/);
      expect(prisma.realm.update).toHaveBeenCalledTimes(1);
    });

    it('does not block unrelated updates of a realm stored misconfigured', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        captchaEnabled: true,
        captchaProvider: null,
        recaptchaSiteKey: null,
        recaptchaSecretKey: null,
        hcaptchaSiteKey: null,
        hcaptchaSecretKey: null,
        captchaScoreThreshold: 0.5,
      });
      await service.update('test-realm', { displayName: 'Renamed' });
      expect(prisma.realm.update).toHaveBeenCalled();
      await expect(
        service.update('test-realm', { recaptchaSiteKey: 'site' }),
      ).rejects.toThrow(/captchaProvider/);
    });
  });

  describe('remove', () => {
    it('should delete the realm', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.realm.delete.mockResolvedValue(mockRealm);

      const result = await service.remove('test-realm');

      expect(result).toEqual(mockRealm);
      expect(prisma.realm.delete).toHaveBeenCalledWith({
        where: { name: 'test-realm' },
      });
    });

    it('should throw NotFoundException when realm does not exist', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(service.remove('nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('refuses to delete the master realm', async () => {
      await expect(service.remove('master')).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.realm.delete).not.toHaveBeenCalled();
    });
  });

  describe('master realm', () => {
    it('cannot be disabled', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...mockRealm,
        name: 'master',
      });

      await expect(
        service.update('master', { enabled: false } as any),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.realm.update).not.toHaveBeenCalled();
    });
  });
});
