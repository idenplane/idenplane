import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { RegistrationService } from './registration.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { RegisterDto } from './dto/register.dto.js';
import { LdapOperationError } from '../user-federation/ldap.client.js';

const FIXED_NOW = new Date('2026-03-01T12:00:00.000Z');
const CREATED_AT = new Date('2026-03-01T11:59:00.000Z');

function makeRealm(overrides: Partial<Realm> = {}): Realm {
  return {
    id: 'realm-1',
    name: 'acme',
    registrationAllowed: true,
    registrationApprovalRequired: false,
    requireEmailVerification: false,
    allowedEmailDomains: [],
    passwordHistoryCount: 0,
    ...overrides,
  } as unknown as Realm;
}

function makeDto(overrides: Partial<RegisterDto> = {}): RegisterDto {
  return {
    username: 'jdoe',
    email: 'jdoe@example.com',
    password: 'S3cure-Passw0rd!',
    firstName: 'John',
    lastName: 'Doe',
    ...overrides,
  } as RegisterDto;
}

/** Let fire-and-forget promises (welcome email) settle. */
const flushPromises = () => new Promise((r) => setImmediate(r));

describe('RegistrationService', () => {
  let service: RegistrationService;
  let hideAttribute: jest.Mock;
  let createDefinitions: jest.Mock;
  let prisma: MockPrismaService & {
    registrationField: Record<string, jest.Mock>;
  };
  let crypto: { hashPassword: jest.Mock };
  let verification: {
    createEmailToken: jest.Mock;
    confirmEmail: jest.Mock;
  };
  let email: { isConfigured: jest.Mock; sendEmail: jest.Mock };
  let themeEmail: {
    localeFor: jest.Mock;
    getSubject: jest.Mock;
    renderEmail: jest.Mock;
  };
  let passwordPolicy: { validate: jest.Mock; recordHistory: jest.Mock };
  let webhooks: { dispatchEvent: jest.Mock };
  let captcha: { verifyForRealm: jest.Mock };
  let config: { get: jest.Mock };

  beforeEach(() => {
    jest.useFakeTimers({
      now: FIXED_NOW,
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });

    const base = createMockPrismaService();
    prisma = Object.assign(base, {
      registrationField: {
        create: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    });
    prisma.registrationField.findMany.mockResolvedValue([]);
    prisma.customAttribute.findMany.mockResolvedValue([]);
    hideAttribute = jest.fn();
    createDefinitions = jest.fn();
    Object.assign(prisma.customAttribute, {
      updateMany: hideAttribute,
      createMany: createDefinitions,
    });
    prisma.$transaction.mockImplementation(async (write) => write(prisma));
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.findMany.mockResolvedValue([]);
    prisma.user.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'user-1', createdAt: CREATED_AT, ...data }),
    );

    crypto = { hashPassword: jest.fn().mockResolvedValue('hashed-pw') };
    verification = {
      createEmailToken: jest.fn().mockResolvedValue('raw-token'),
      confirmEmail: jest.fn(),
    };
    email = {
      isConfigured: jest.fn().mockResolvedValue(true),
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };
    themeEmail = {
      getSubject: jest.fn((_r: Realm, key: string) => `subject:${key}`),
      localeFor: jest.fn().mockResolvedValue('en'),
      renderEmail: jest.fn(
        (_r: Realm, tpl: string, vars: Record<string, string>) =>
          `<html>${tpl}:${JSON.stringify(vars)}</html>`,
      ),
    };
    passwordPolicy = {
      validate: jest.fn().mockReturnValue({ valid: true, errors: [] }),
      recordHistory: jest.fn().mockResolvedValue(undefined),
    };
    webhooks = { dispatchEvent: jest.fn().mockResolvedValue(undefined) };
    captcha = { verifyForRealm: jest.fn().mockResolvedValue(undefined) };
    config = {
      get: jest.fn((key: string, def?: string) =>
        key === 'BASE_URL' ? 'https://id.example.test' : def,
      ),
    };

    service = new RegistrationService(
      prisma as any,
      crypto as any,
      verification as any,
      email as any,
      themeEmail as any,
      passwordPolicy as any,
      webhooks as any,
      captcha as any,
      config as any,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ─── register ──────────────────────────────────────────────────────────

  describe('register()', () => {
    it('rejects with Forbidden when self-registration is disabled, before CAPTCHA or any lookup', async () => {
      const realm = makeRealm({ registrationAllowed: false });

      await expect(service.register(realm, makeDto())).rejects.toThrow(
        ForbiddenException,
      );
      expect(captcha.verifyForRealm).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it("verifies the realm's CAPTCHA with the caller's token and remote IP", async () => {
      const realm = makeRealm();
      await service.register(realm, makeDto({ captchaToken: 'cap-tok' }), {
        remoteIp: '203.0.113.9',
      });

      expect(captcha.verifyForRealm).toHaveBeenCalledWith(realm, 'cap-tok', {
        action: 'register',
        remoteIp: '203.0.113.9',
      });
    });

    it('propagates a CAPTCHA failure and creates nothing', async () => {
      captcha.verifyForRealm.mockRejectedValue(
        new BadRequestException('CAPTCHA verification failed'),
      );

      await expect(service.register(makeRealm(), makeDto())).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('propagates a CAPTCHA provider outage (503)', async () => {
      captcha.verifyForRealm.mockRejectedValue(
        new ServiceUnavailableException('provider down'),
      );
      await expect(service.register(makeRealm(), makeDto())).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    describe('email domain allow-list', () => {
      const realm = makeRealm({
        allowedEmailDomains: ['Example.COM', 'corp.test'],
      });

      it('accepts an allowed domain case-insensitively', async () => {
        await expect(
          service.register(realm, makeDto({ email: 'a@EXAMPLE.com' })),
        ).resolves.toMatchObject({ userId: 'user-1' });
      });

      it('rejects a domain not on the list', async () => {
        await expect(
          service.register(realm, makeDto({ email: 'a@evil.test' })),
        ).rejects.toThrow(
          "Email domain 'evil.test' is not allowed for self-registration",
        );
        expect(prisma.user.create).not.toHaveBeenCalled();
      });

      it('rejects an address without a domain part', async () => {
        await expect(
          service.register(realm, makeDto({ email: 'no-at-sign' })),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.user.create).not.toHaveBeenCalled();
      });

      it('rejects a subdomain of an allowed domain (exact match only)', async () => {
        await expect(
          service.register(realm, makeDto({ email: 'a@sub.corp.test' })),
        ).rejects.toThrow(BadRequestException);
      });

      it('a quoted local part containing @ bypasses the domain allow-list', async () => {
        await expect(
          service.register(
            realm,
            makeDto({ email: '"a@corp.test@"@evil.test' }),
          ),
        ).rejects.toThrow(BadRequestException);
      });
    });

    it('skips the domain check when the allow-list is empty', async () => {
      await expect(
        service.register(
          makeRealm({ allowedEmailDomains: [] }),
          makeDto({ email: 'x@anything.test' }),
        ),
      ).resolves.toMatchObject({ userId: 'user-1' });
    });

    it('rejects a taken username with Conflict, scoped to the realm', async () => {
      prisma.user.findUnique.mockResolvedValueOnce({ id: 'other' });

      await expect(service.register(makeRealm(), makeDto())).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { realmId_username: { realmId: 'realm-1', username: 'jdoe' } },
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('rejects a differently cased email already in use, scoped to the realm', async () => {
      prisma.user.findFirst.mockResolvedValueOnce({
        id: 'other',
        email: 'jdoe@example.com',
      });
      await expect(
        service.register(makeRealm(), makeDto({ email: 'JDOE@example.com' })),
      ).rejects.toThrow("Email 'JDOE@example.com' is already in use");
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          email: { equals: 'JDOE@example.com', mode: 'insensitive' },
        },
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('rejects a password that fails the realm policy, joining the errors', async () => {
      passwordPolicy.validate.mockReturnValue({
        valid: false,
        errors: ['Too short', 'Needs a digit'],
      });

      await expect(service.register(makeRealm(), makeDto())).rejects.toThrow(
        'Too short. Needs a digit',
      );
      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('creates an enabled, pre-verified user when no approval or verification is required', async () => {
      const result = await service.register(makeRealm(), makeDto());

      expect(crypto.hashPassword).toHaveBeenCalledWith('S3cure-Passw0rd!');
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          username: 'jdoe',
          email: 'jdoe@example.com',
          firstName: 'John',
          lastName: 'Doe',
          enabled: true,
          passwordHash: 'hashed-pw',
          passwordChangedAt: FIXED_NOW,
          emailVerified: true,
        },
      });
      // the plaintext password is never stored
      const data = prisma.user.create.mock.calls[0][0].data;
      expect(JSON.stringify(data)).not.toContain('S3cure-Passw0rd!');
      expect(result).toEqual({
        userId: 'user-1',
        requiresApproval: false,
        emailSent: false,
      });
    });

    it('dispatches user.registered and sends a welcome email for a normal registration', async () => {
      const realm = makeRealm();
      await service.register(realm, makeDto());
      await flushPromises();

      expect(webhooks.dispatchEvent).toHaveBeenCalledWith({
        realmId: 'realm-1',
        eventType: 'user.registered',
        payload: {
          userId: 'user-1',
          username: 'jdoe',
          email: 'jdoe@example.com',
          firstName: 'John',
          lastName: 'Doe',
          createdAt: CREATED_AT.toISOString(),
        },
      });
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        realm,
        'welcome',
        {
          username: 'jdoe',
        },
        'en',
      );
      expect(email.sendEmail).toHaveBeenCalledWith(
        'acme',
        'jdoe@example.com',
        'subject:welcomeSubject',
        expect.any(String),
      );
    });

    it('does not fail the registration when the welcome email fails', async () => {
      email.sendEmail.mockRejectedValue(new Error('SMTP down'));

      await expect(
        service.register(makeRealm(), makeDto()),
      ).resolves.toMatchObject({ userId: 'user-1' });
      await flushPromises();
      expect(email.sendEmail).toHaveBeenCalled();
    });

    it('sends no welcome email when the user has no email', async () => {
      await service.register(makeRealm(), makeDto({ email: '' }));
      await flushPromises();
      expect(email.isConfigured).not.toHaveBeenCalled();
      expect(email.sendEmail).not.toHaveBeenCalled();
    });

    it('creates a disabled user and dispatches user.approval_pending when approval is required', async () => {
      const result = await service.register(
        makeRealm({ registrationApprovalRequired: true }),
        makeDto(),
      );
      await flushPromises();

      expect(prisma.user.create.mock.calls[0][0].data.enabled).toBe(false);
      expect(webhooks.dispatchEvent).toHaveBeenCalledTimes(1);
      expect(webhooks.dispatchEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          realmId: 'realm-1',
          eventType: 'user.approval_pending',
        }),
      );
      // no welcome email before approval
      expect(email.sendEmail).not.toHaveBeenCalled();
      expect(result).toEqual({
        userId: 'user-1',
        requiresApproval: true,
        emailSent: false,
      });
    });

    it('creates an unverified user and emails a 24h verification link when verification is required', async () => {
      const realm = makeRealm({ requireEmailVerification: true });
      const result = await service.register(realm, makeDto());

      expect(prisma.user.create.mock.calls[0][0].data.emailVerified).toBe(
        false,
      );
      expect(verification.createEmailToken).toHaveBeenCalledWith(
        'user-1',
        'jdoe@example.com',
        'email_verification',
        86400,
        0,
      );
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        realm,
        'verify-email',
        {
          verifyUrl:
            'https://id.example.test/realms/acme/verify-email?token=raw-token',
        },
        'en',
      );
      expect(email.sendEmail).toHaveBeenCalledWith(
        'acme',
        'jdoe@example.com',
        'subject:verifyEmailSubject',
        expect.stringContaining('verify-email'),
      );
      expect(result.emailSent).toBe(true);
    });

    it('reports emailSent=false when SMTP is not configured', async () => {
      email.isConfigured.mockResolvedValue(false);
      const result = await service.register(
        makeRealm({ requireEmailVerification: true }),
        makeDto(),
      );
      expect(email.sendEmail).not.toHaveBeenCalled();
      expect(result.emailSent).toBe(false);
    });

    it('stores only custom attributes that exist in the realm', async () => {
      prisma.customAttribute.findMany.mockResolvedValue([
        {
          id: 'attr-dept',
          realmId: 'realm-1',
          name: 'department',
          showOnRegistration: true,
          type: 'text',
        },
      ]);

      await service.register(
        makeRealm(),
        makeDto({
          attributes: { department: 'R&D', unknownField: 'x' },
        } as Partial<RegisterDto>),
      );

      expect(
        prisma.user.create.mock.calls[0][0].data.attributes.create,
      ).toEqual([
        {
          attribute: {
            connect: {
              id: 'attr-dept',
              realmId: 'realm-1',
              showOnRegistration: true,
            },
          },
          value: 'R&D',
        },
      ]);
    });

    it('enforces public definitions before any directory or account write and persists validated defaults atomically', async () => {
      prisma.registrationField.findMany.mockResolvedValue([
        {
          name: 'size',
          realmId: 'realm-1',
          displayName: 'Size',
          type: 'select',
          enabled: true,
          required: true,
          defaultValue: 'M',
          options: ['S', 'M'],
          validationPattern: '^[SM]$',
        },
        { name: 'blocked', type: 'text', enabled: false },
        { name: 'staff', type: 'text', enabled: true },
        {
          name: 'verification',
          type: 'password',
          enabled: true,
          defaultValue: 'never-show',
        },
      ]);
      prisma.customAttribute.findMany.mockResolvedValue([
        { name: 'blocked', showOnRegistration: true },
        { name: 'staff', showOnRegistration: false },
        {
          id: '1',
          name: 'colors',
          type: 'multi-select',
          options: ['red', 'blue'],
          required: true,
          showOnRegistration: true,
        },
      ]);
      await expect(
        service.register(makeRealm(), makeDto()),
      ).rejects.toMatchObject({
        response: { message: ["attributes.colors: 'colors' is required."] },
      });
      await expect(
        service.register(
          makeRealm(),
          makeDto({ attributes: { colors: 'blue', size: 'L' } }),
        ),
      ).rejects.toMatchObject({
        response: { message: ["attributes.size: Invalid value for 'Size'"] },
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
      await service.register(
        makeRealm(),
        makeDto({
          attributes: {
            colors: 'blue,red',
            blocked: 'value',
            staff: 'true',
            verification: 'discard',
          },
        }),
      );
      expect(
        prisma.user.create.mock.calls[0][0].data.attributes.create,
      ).toEqual([
        {
          value: 'M',
          attribute: {
            connect: expect.objectContaining({
              realmId_name: { realmId: 'realm-1', name: 'size' },
              showOnRegistration: true,
            }),
          },
        },
        {
          value: 'blue,red',
          attribute: {
            connect: expect.objectContaining({
              id: '1',
              showOnRegistration: true,
            }),
          },
        },
      ]);
    });

    it('registers without persisting an invalid legacy default when the API omits the field', async () => {
      prisma.registrationField.findMany.mockResolvedValue([
        {
          id: 'age',
          realmId: 'realm-1',
          name: 'age',
          displayName: 'Age',
          type: 'number',
          enabled: true,
          required: false,
          defaultValue: 'abc',
        },
      ]);
      await service.register(makeRealm(), makeDto());
      expect(
        prisma.user.create.mock.calls[0][0].data.attributes,
      ).toBeUndefined();
      expect(createDefinitions).not.toHaveBeenCalled();
    });

    it('connects to a public backing definition created by another first sign-up', async () => {
      prisma.registrationField.findMany.mockResolvedValue([
        {
          realmId: 'realm-1',
          name: 'department',
          displayName: 'Department',
          type: 'text',
          enabled: true,
        },
      ]);
      createDefinitions.mockResolvedValue({ count: 0 });
      await service.register(
        makeRealm(),
        makeDto({ attributes: { department: 'Sales' } }),
      );
      expect(createDefinitions).toHaveBeenCalledWith({
        skipDuplicates: true,
        data: [
          {
            realmId: 'realm-1',
            name: 'department',
            displayName: 'Department',
            showOnRegistration: true,
            showOnProfile: false,
          },
        ],
      });
      expect(
        prisma.user.create.mock.calls[0][0].data.attributes.create,
      ).toEqual([
        {
          value: 'Sales',
          attribute: {
            connect: {
              realmId_name: { realmId: 'realm-1', name: 'department' },
              showOnRegistration: true,
              type: 'text',
              mapToOidcClaim: null,
            },
          },
        },
      ]);
    });

    it('writes no attribute rows when none of the attributes are known', async () => {
      prisma.customAttribute.findMany.mockResolvedValue([]);
      await service.register(
        makeRealm(),
        makeDto({ attributes: { bogus: 'x' } } as Partial<RegisterDto>),
      );
      expect(createDefinitions).not.toHaveBeenCalled();
      expect(
        prisma.user.create.mock.calls[0][0].data.attributes,
      ).toBeUndefined();
    });

    it('names every missing public field and custom attribute in the validation response', async () => {
      prisma.registrationField.findMany.mockResolvedValue([
        {
          name: 'dept',
          displayName: 'Department',
          type: 'text',
          enabled: true,
          required: true,
          sortOrder: 1,
        },
        {
          name: 'ok',
          displayName: 'Agreement',
          type: 'checkbox',
          enabled: true,
          required: true,
          sortOrder: 2,
        },
      ]);
      prisma.customAttribute.findMany.mockResolvedValue([
        {
          name: 'team',
          displayName: ' ',
          showOnRegistration: true,
          required: true,
          sortOrder: 3,
        },
        { name: 'private', showOnRegistration: false, required: true },
      ]);
      const submissions: RegisterDto['attributes'][] = [
        undefined,
        {},
        { dept: '  ' },
      ];
      for (const attributes of submissions) {
        await expect(
          service.register(makeRealm(), makeDto({ attributes })),
        ).rejects.toMatchObject({
          response: {
            statusCode: 400,
            error: 'Bad Request',
            message: [
              "attributes.dept: 'Department' is required.",
              "attributes.ok: 'Agreement' is required.",
              "attributes.team: 'team' is required.",
            ],
          },
        });
      }
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(createDefinitions).not.toHaveBeenCalled();
    });

    it('records password history when the realm keeps history', async () => {
      await service.register(makeRealm({ passwordHistoryCount: 5 }), makeDto());
      expect(passwordPolicy.recordHistory).toHaveBeenCalledWith(
        'user-1',
        'realm-1',
        'hashed-pw',
        5,
      );
    });

    it('does not record password history when the realm keeps none', async () => {
      await service.register(makeRealm(), makeDto());
      expect(passwordPolicy.recordHistory).not.toHaveBeenCalled();
    });
  });

  // ─── sendVerificationEmail ────────────────────────────────────────────

  describe('sendVerificationEmail()', () => {
    it('returns false and creates no token when SMTP is not configured', async () => {
      email.isConfigured.mockResolvedValue(false);
      await expect(
        service.sendVerificationEmail(makeRealm(), 'user-1', 'a@b.test'),
      ).resolves.toBe(false);
      expect(verification.createEmailToken).not.toHaveBeenCalled();
      expect(email.sendEmail).not.toHaveBeenCalled();
    });

    it('on resend uses the rate-limited token creator', async () => {
      await expect(
        service.sendVerificationEmail(makeRealm(), 'user-1', 'a@b.test', {
          resend: true,
        }),
      ).resolves.toBe(true);
      expect(verification.createEmailToken).toHaveBeenCalledWith(
        'user-1',
        'a@b.test',
        'email_verification',
        86400,
        60,
      );
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        expect.anything(),
        'verify-email',
        {
          verifyUrl:
            'https://id.example.test/realms/acme/verify-email?token=raw-token',
        },
        'en',
      );
    });

    it('sends nothing on resend when a link went out recently', async () => {
      verification.createEmailToken.mockResolvedValue(null);
      await expect(
        service.sendVerificationEmail(makeRealm(), 'user-1', 'a@b.test', {
          resend: true,
        }),
      ).resolves.toBe(false);
      expect(email.sendEmail).not.toHaveBeenCalled();
    });

    it('falls back to the default base URL when BASE_URL is unset', async () => {
      config.get.mockImplementation((_k: string, def?: string) => def);
      await service.sendVerificationEmail(makeRealm(), 'user-1', 'a@b.test');
      expect(config.get).toHaveBeenCalledWith(
        'BASE_URL',
        'http://localhost:3000',
      );
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        expect.anything(),
        'verify-email',
        {
          verifyUrl:
            'http://localhost:3000/realms/acme/verify-email?token=raw-token',
        },
        'en',
      );
    });
  });

  // ─── sendWelcomeEmail ─────────────────────────────────────────────────

  describe('sendWelcomeEmail()', () => {
    it('does nothing when SMTP is not configured', async () => {
      email.isConfigured.mockResolvedValue(false);
      await service.sendWelcomeEmail(makeRealm(), 'a@b.test', 'jdoe');
      expect(themeEmail.renderEmail).not.toHaveBeenCalled();
      expect(email.sendEmail).not.toHaveBeenCalled();
    });
  });

  // ─── verifyEmail ──────────────────────────────────────────────────────

  describe('verifyEmail()', () => {
    it('fails if the realm-bound verification token cannot be confirmed', async () => {
      verification.confirmEmail.mockResolvedValue(null);
      await expect(service.verifyEmail(makeRealm(), 'bad')).resolves.toEqual({
        success: false,
      });
      expect(verification.confirmEmail).toHaveBeenCalledWith('bad', 'realm-1');
    });

    it('returns the verified user without bypassing administrator approval', async () => {
      verification.confirmEmail.mockResolvedValue({
        id: 'user-1',
        enabled: false,
      });
      await expect(
        service.verifyEmail(
          makeRealm({ registrationApprovalRequired: true }),
          'tok',
        ),
      ).resolves.toEqual({ success: true, userId: 'user-1' });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(webhooks.dispatchEvent).not.toHaveBeenCalled();
    });
  });

  // ─── resendVerificationEmail ──────────────────────────────────────────

  describe('resendVerificationEmail()', () => {
    it('reports not sent for an unknown email (no enumeration, no email)', async () => {
      await expect(
        service.resendVerificationEmail(makeRealm(), 'ghost@x.test'),
      ).resolves.toEqual({ sent: false });
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          email: { equals: 'ghost@x.test', mode: 'insensitive' },
        },
        take: 2,
      });
      expect(email.sendEmail).not.toHaveBeenCalled();
    });

    it('sends nothing to an already verified user', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'a@b.test',
        emailVerified: true,
      });
      await expect(
        service.resendVerificationEmail(makeRealm(), 'a@b.test'),
      ).resolves.toEqual({ sent: false });
      expect(verification.createEmailToken).not.toHaveBeenCalled();
      expect(email.sendEmail).not.toHaveBeenCalled();
    });

    it('resends to the stored address when the requested case differs', async () => {
      prisma.user.findMany.mockResolvedValue([
        {
          id: 'user-1',
          email: 'a@b.test',
          emailVerified: false,
        },
      ]);
      await expect(
        service.resendVerificationEmail(makeRealm(), 'A@B.test'),
      ).resolves.toEqual({ sent: true });
      expect(verification.createEmailToken).toHaveBeenCalledWith(
        'user-1',
        'a@b.test',
        'email_verification',
        86400,
        60,
      );
      expect(email.sendEmail).toHaveBeenCalledWith(
        'acme',
        'a@b.test',
        'subject:verifyEmailSubject',
        expect.any(String),
      );
    });

    it('reports not sent when throttled', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'a@b.test',
        emailVerified: false,
      });
      verification.createEmailToken.mockResolvedValue(null);
      await expect(
        service.resendVerificationEmail(makeRealm(), 'a@b.test'),
      ).resolves.toEqual({ sent: false });
    });
  });

  // ─── getPendingRegistrations ──────────────────────────────────────────

  describe('getPendingRegistrations()', () => {
    it('excludes old accounts, sessions and prior sign-ins from the page and total', async () => {
      prisma.$queryRaw.mockResolvedValue([{ id: 'signed-in-before-disable' }]);
      prisma.user.findMany.mockResolvedValue([
        { id: 'u1', username: 'a', createdAt: CREATED_AT },
        { id: 'u2', username: 'b', createdAt: CREATED_AT },
      ]);
      prisma.user.count.mockResolvedValue(7);
      prisma.userAttribute.findMany.mockImplementation(
        ({ where }: { where: { userId: string } }) =>
          Promise.resolve(
            where.userId === 'u1'
              ? [
                  { attribute: { name: 'dept' }, value: 'R&D' },
                  { attribute: { name: 'phone' }, value: '123' },
                ]
              : [],
          ),
      );

      const result = await service.getPendingRegistrations(makeRealm(), 10, 5);

      const since = new Date('2026-01-30T12:00:00.000Z');
      expect(prisma.$queryRaw).toHaveBeenCalledWith(
        expect.any(Array),
        'realm-1',
        since,
        'LOGIN',
      );
      const where = {
        realmId: 'realm-1',
        enabled: false,
        createdAt: { gte: since },
        sessions: { none: {} },
        loginSessions: { none: {} },
        proxySessions: { none: {} },
        id: { notIn: ['signed-in-before-disable'] },
      };
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: 10,
          take: 5,
        }),
      );
      // never selects secrets such as the password hash
      expect(
        prisma.user.findMany.mock.calls[0][0].select.passwordHash,
      ).toBeUndefined();
      expect(prisma.user.count).toHaveBeenCalledWith({ where });
      expect(result.total).toBe(7);
      expect(result.users).toEqual([
        {
          id: 'u1',
          username: 'a',
          createdAt: CREATED_AT,
          attributes: { dept: 'R&D', phone: '123' },
        },
        { id: 'u2', username: 'b', createdAt: CREATED_AT, attributes: {} },
      ]);
    });

    it('defaults to skip=0, take=20', async () => {
      prisma.user.findMany.mockResolvedValue([]);
      prisma.user.count.mockResolvedValue(0);
      await service.getPendingRegistrations(makeRealm());
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 20 }),
      );
    });
  });

  // ─── approveRegistration ──────────────────────────────────────────────

  describe('approveRegistration()', () => {
    const pending = {
      id: 'user-1',
      username: 'jdoe',
      email: 'jdoe@example.com',
      emailVerified: false,
      enabled: false,
    };

    it('throws NotFound when there is no disabled user with that id in the realm', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.approveRegistration(makeRealm(), 'user-1', {}),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { id: 'user-1', realmId: 'realm-1', enabled: false },
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(webhooks.dispatchEvent).not.toHaveBeenCalled();
    });

    it('enables the user, sends a verification email if still unverified, and dispatches user.approved', async () => {
      prisma.user.findFirst.mockResolvedValue(pending);
      const realm = makeRealm({ requireEmailVerification: true });

      const result = await service.approveRegistration(realm, 'user-1', {
        note: 'looks fine',
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { enabled: true },
      });
      expect(verification.createEmailToken).toHaveBeenCalledWith(
        'user-1',
        'jdoe@example.com',
        'email_verification',
        86400,
        0,
      );
      expect(email.sendEmail).toHaveBeenCalledWith(
        'acme',
        'jdoe@example.com',
        'subject:verifyEmailSubject',
        expect.any(String),
      );
      expect(webhooks.dispatchEvent).toHaveBeenCalledWith({
        realmId: 'realm-1',
        eventType: 'user.approved',
        payload: {
          userId: 'user-1',
          username: 'jdoe',
          email: 'jdoe@example.com',
          approvedBy: 'admin',
          approvedAt: FIXED_NOW.toISOString(),
          note: 'looks fine',
        },
      });
      expect(result).toEqual({ success: true, note: 'looks fine' });
    });

    it('sends a welcome email when verification is not required', async () => {
      prisma.user.findFirst.mockResolvedValue(pending);
      await service.approveRegistration(makeRealm(), 'user-1', {});
      expect(verification.createEmailToken).not.toHaveBeenCalled();
      expect(email.sendEmail).toHaveBeenCalledWith(
        'acme',
        'jdoe@example.com',
        'subject:welcomeSubject',
        expect.any(String),
      );
    });

    it('sends a welcome email when the email is already verified', async () => {
      prisma.user.findFirst.mockResolvedValue({
        ...pending,
        emailVerified: true,
      });
      await service.approveRegistration(
        makeRealm({ requireEmailVerification: true }),
        'user-1',
        {},
      );
      expect(verification.createEmailToken).not.toHaveBeenCalled();
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        expect.anything(),
        'welcome',
        { username: 'jdoe' },
        'en',
      );
    });

    it('sends no email for a user without an email address', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...pending, email: null });
      await service.approveRegistration(makeRealm(), 'user-1', {});
      await service.approveRegistration(
        makeRealm({ requireEmailVerification: true }),
        'user-1',
        {},
      );
      expect(email.isConfigured).not.toHaveBeenCalled();
      expect(email.sendEmail).not.toHaveBeenCalled();
      expect(webhooks.dispatchEvent).toHaveBeenCalledTimes(2);
    });
  });

  // ─── rejectRegistration ───────────────────────────────────────────────

  describe('rejectRegistration()', () => {
    it('throws NotFound and deletes nothing when no pending user matches', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.rejectRegistration(makeRealm(), 'user-1', { reason: 'spam' }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { id: 'user-1', realmId: 'realm-1', enabled: false },
      });
      expect(prisma.user.delete).not.toHaveBeenCalled();
    });

    it('deletes the user and dispatches user.rejected with the reason', async () => {
      prisma.user.findFirst.mockResolvedValue({
        id: 'user-1',
        username: 'jdoe',
        email: 'jdoe@example.com',
      });

      await expect(
        service.rejectRegistration(makeRealm(), 'user-1', { reason: 'spam' }),
      ).resolves.toEqual({ success: true });
      expect(prisma.user.delete).toHaveBeenCalledWith({
        where: { id: 'user-1' },
      });
      expect(webhooks.dispatchEvent).toHaveBeenCalledWith({
        realmId: 'realm-1',
        eventType: 'user.rejected',
        payload: {
          userId: 'user-1',
          username: 'jdoe',
          email: 'jdoe@example.com',
          rejectedAt: FIXED_NOW.toISOString(),
          reason: 'spam',
        },
      });
    });
  });

  // ─── LDAP sync registrations ──────────────────────────────────────────

  describe('with a WRITABLE LDAP provider that syncs registrations', () => {
    let ldapWrite: { createEntry: jest.Mock; deleteEntry: jest.Mock };
    let undo: jest.Mock;

    beforeEach(() => {
      undo = jest.fn().mockResolvedValue(undefined);
      ldapWrite = {
        createEntry: jest.fn().mockResolvedValue({
          federationId: 'fed-1',
          externalId: 'uuid-1',
          dn: 'uid=jdoe,ou=people,dc=example,dc=test',
          undo,
        }),
        deleteEntry: jest.fn().mockResolvedValue(true),
      };
      service = new RegistrationService(
        prisma as any,
        crypto as any,
        verification as any,
        email as any,
        themeEmail as any,
        passwordPolicy as any,
        webhooks as any,
        captcha as any,
        config as any,
        undefined,
        ldapWrite as any,
      );
    });

    it('creates the entry first, with the password kept only in LDAP', async () => {
      prisma.customAttribute.findMany.mockResolvedValue([
        {
          id: 'dept',
          name: 'department',
          type: 'text',
          showOnRegistration: true,
        },
      ]);
      await service.register(
        makeRealm({ passwordHistoryCount: 5 }),
        makeDto({ attributes: { department: 'R&D' } } as Partial<RegisterDto>),
      );
      expect(ldapWrite.createEntry).toHaveBeenCalledWith(
        'realm-1',
        {
          username: 'jdoe',
          email: 'jdoe@example.com',
          firstName: 'John',
          lastName: 'Doe',
          custom: { department: 'R&D' },
        },
        'S3cure-Passw0rd!',
      );
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          passwordHash: null,
          passwordChangedAt: null,
          federationLink: 'fed-1',
          federationExternalId: 'uuid-1',
        }),
      });
      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(passwordPolicy.recordHistory).not.toHaveBeenCalled();
    });

    it('creates no user when the directory has the name (409)', async () => {
      ldapWrite.createEntry.mockRejectedValue(
        new LdapOperationError(
          'write',
          'entry already exists (LDAP result 68)',
          68,
        ),
      );
      await expect(service.register(makeRealm(), makeDto())).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('deletes the entry again when the user cannot be saved', async () => {
      prisma.user.create.mockRejectedValue(new Error('db down'));
      await expect(service.register(makeRealm(), makeDto())).rejects.toThrow(
        'db down',
      );
      expect(undo).toHaveBeenCalled();
    });

    it('a rejected registration deletes the entry first, and is kept when LDAP refuses', async () => {
      const pending = {
        id: 'user-1',
        username: 'jdoe',
        email: 'jdoe@example.com',
        federationLink: 'fed-1',
        federationExternalId: 'uuid-1',
      };
      prisma.user.findFirst.mockResolvedValue(pending);
      ldapWrite.deleteEntry.mockRejectedValueOnce(
        new LdapOperationError('write', 'busy (LDAP result 51)', 51),
      );
      await expect(
        service.rejectRegistration(makeRealm(), 'user-1', {}),
      ).rejects.toThrow(BadGatewayException);
      expect(prisma.user.delete).not.toHaveBeenCalled();

      await service.rejectRegistration(makeRealm(), 'user-1', {});
      expect(ldapWrite.deleteEntry).toHaveBeenLastCalledWith(pending);
      expect(prisma.user.delete).toHaveBeenCalledWith({
        where: { id: 'user-1' },
      });
    });
  });

  // ─── Registration fields ──────────────────────────────────────────────

  describe('registration fields', () => {
    it('allows disabling or deleting an invalid legacy field but rejects creating, editing or re-enabling it', async () => {
      const field = {
        name: 'dept',
        displayName: 'Department',
        type: 'select',
        options: [],
        validationPattern: '[',
        placeholder: null,
        enabled: true,
      };
      prisma.registrationField.findFirst.mockResolvedValue(field);
      for (const patch of [
        { enabled: false },
        {
          displayName: 'Department',
          type: 'select',
          options: [],
          validationPattern: '[',
          placeholder: '',
          enabled: false,
        },
      ])
        await service.updateRegistrationField(makeRealm(), 'f1', patch);
      expect(prisma.registrationField.update).toHaveBeenCalledTimes(2);
      await expect(
        service.createRegistrationField(makeRealm(), {
          name: 'dept',
          displayName: 'Department',
          type: 'select',
          options: [],
        }),
      ).rejects.toThrow('options');
      await expect(
        service.updateRegistrationField(makeRealm(), 'f1', {
          enabled: false,
          validationPattern: '(a+)+',
        }),
      ).rejects.toThrow('regular expression');
      prisma.registrationField.findFirst.mockResolvedValue({
        ...field,
        enabled: false,
      });
      await expect(
        service.updateRegistrationField(makeRealm(), 'f1', {
          enabled: true,
          validationPattern: undefined,
        }),
      ).rejects.toThrow('regular expression');
      await expect(
        service.updateRegistrationField(makeRealm(), 'f1', {
          enabled: true,
          validationPattern: '',
        }),
      ).rejects.toThrow('options');
      expect(prisma.registrationField.update).toHaveBeenCalledTimes(2);
      await service.deleteRegistrationField(makeRealm(), 'f1');
      expect(prisma.registrationField.delete).toHaveBeenCalledWith({
        where: { id: 'f1' },
      });
    });
    it('refuses unsafe patterns and invalid defaults on create and update', async () => {
      const field = { name: 'dept', displayName: 'Department' };
      await expect(
        service.createRegistrationField(makeRealm(), {
          ...field,
          validationPattern: '(a+)+$',
        }),
      ).rejects.toThrow('regular expression');
      prisma.registrationField.findFirst.mockResolvedValue({
        ...field,
        type: 'select',
        options: ['R&D'],
      });
      await expect(
        service.updateRegistrationField(makeRealm(), 'field', {
          defaultValue: 'Other',
        }),
      ).rejects.toThrow('Department');
      expect(prisma.registrationField.update).not.toHaveBeenCalled();
    });

    it('creates a field with defaults applied', async () => {
      prisma.registrationField.create.mockResolvedValue({ id: 'f1' });
      await expect(
        service.createRegistrationField(makeRealm(), {
          name: 'dept',
          displayName: 'Department',
        } as any),
      ).resolves.toEqual({ id: 'f1' });
      expect(prisma.registrationField.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          name: 'dept',
          displayName: 'Department',
          type: 'text',
          required: false,
          placeholder: undefined,
          helpText: undefined,
          options: [],
          validationPattern: undefined,
          defaultValue: undefined,
          sortOrder: 0,
          enabled: true,
        },
      });
    });

    it('creates a field with explicit values', async () => {
      await service.createRegistrationField(makeRealm(), {
        name: 'size',
        displayName: 'Size',
        type: 'select',
        required: true,
        options: ['S', 'M'],
        sortOrder: 3,
        enabled: false,
        placeholder: 'pick',
        helpText: 'help',
        validationPattern: '^[SM]$',
        defaultValue: 'S',
      } as any);
      expect(prisma.registrationField.create.mock.calls[0][0].data).toEqual(
        expect.objectContaining({
          type: 'select',
          required: true,
          options: ['S', 'M'],
          sortOrder: 3,
          enabled: false,
          validationPattern: '^[SM]$',
        }),
      );
    });

    it('lists all fields of the realm ordered by sortOrder', async () => {
      prisma.registrationField.findMany.mockResolvedValue([{ id: 'f1' }]);
      await expect(service.getRegistrationFields(makeRealm())).resolves.toEqual(
        [{ id: 'f1' }],
      );
      expect(prisma.registrationField.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: { sortOrder: 'asc' },
      });
    });

    it('lists only enabled fields for the public form', async () => {
      prisma.registrationField.findMany.mockResolvedValue([]);
      await service.getEnabledRegistrationFields(makeRealm());
      expect(prisma.registrationField.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: { sortOrder: 'asc' },
      });
    });

    it('refuses to update a field of another realm', async () => {
      prisma.registrationField.findFirst.mockResolvedValue(null);
      await expect(
        service.updateRegistrationField(makeRealm(), 'f-other', {
          displayName: 'x',
        } as any),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.registrationField.findFirst).toHaveBeenCalledWith({
        where: { id: 'f-other', realmId: 'realm-1' },
      });
      expect(prisma.registrationField.update).not.toHaveBeenCalled();
    });

    it('updates a field of this realm (name is immutable)', async () => {
      prisma.registrationField.findFirst.mockResolvedValue({ id: 'f1' });
      prisma.registrationField.update.mockResolvedValue({ id: 'f1' });
      await service.updateRegistrationField(makeRealm(), 'f1', {
        name: 'renamed',
        displayName: 'New',
        required: true,
      } as any);
      const call = prisma.registrationField.update.mock.calls[0][0];
      expect(call.where).toEqual({ id: 'f1' });
      expect(call.data).toEqual(
        expect.objectContaining({ displayName: 'New', required: true }),
      );
      expect(call.data).not.toHaveProperty('name');
      expect(call.data).not.toHaveProperty('realmId');
    });

    it('refuses to delete a field of another realm', async () => {
      prisma.registrationField.findFirst.mockResolvedValue(null);
      await expect(
        service.deleteRegistrationField(makeRealm(), 'f-other'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.registrationField.delete).not.toHaveBeenCalled();
    });

    it('deletes a field of this realm', async () => {
      prisma.registrationField.findFirst.mockResolvedValue({
        id: 'f1',
        name: 'team',
      });
      await service.deleteRegistrationField(makeRealm(), 'f1');
      expect(hideAttribute).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', name: 'team', showOnRegistration: true },
        data: { showOnRegistration: false },
      });
      expect(prisma.registrationField.delete).toHaveBeenCalledWith({
        where: { id: 'f1' },
      });
    });
  });
});
