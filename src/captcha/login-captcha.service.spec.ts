import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import {
  LoginCaptchaService,
  LoginCaptchaUnavailableException,
  LOGIN_CAPTCHA_UNAVAILABLE_MESSAGE,
  captchaTokenFrom,
  hostedPageHostname,
} from './login-captcha.service.js';

const IP = '203.0.113.9';

describe('LoginCaptchaService', () => {
  let prisma: {
    loginFailure: { count: jest.Mock };
    user: { findUnique: jest.Mock; findMany: jest.Mock };
  };
  let captcha: { verifyToken: jest.Mock };
  let service: LoginCaptchaService;

  const realm = (over: Partial<Realm> = {}): Realm =>
    ({
      id: 'realm-1',
      name: 'r1',
      captchaOnLogin: true,
      captchaLoginAfterFailures: 3,
      failureResetTime: 600,
      captchaProvider: 'hcaptcha',
      hcaptchaSiteKey: 'hc-site',
      ...over,
    }) as Realm;

  /** Failures per IP and per account, as the database would count them. */
  const failures = (byIp: number, byAccount: number) =>
    prisma.loginFailure.count.mockImplementation(
      ({ where, take }: { where: { ipAddress?: string }; take: number }) =>
        Promise.resolve(Math.min(where.ipAddress ? byIp : byAccount, take)),
    );

  beforeEach(() => {
    prisma = {
      loginFailure: { count: jest.fn().mockResolvedValue(0) },
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    captcha = { verifyToken: jest.fn().mockResolvedValue(undefined) };
    service = new LoginCaptchaService(prisma as any, captcha as any);
  });

  describe('isRequired', () => {
    it('is never required, and queries nothing, with captchaOnLogin off', async () => {
      failures(100, 100);
      await expect(
        service.isRequired(realm({ captchaOnLogin: false }), IP, 'user-1'),
      ).resolves.toBe(false);
      expect(prisma.loginFailure.count).not.toHaveBeenCalled();
    });

    it('is not required below the threshold', async () => {
      failures(2, 2);
      await expect(service.isRequired(realm(), IP, 'user-1')).resolves.toBe(
        false,
      );
    });

    it('is required once the client IP reaches the threshold', async () => {
      failures(3, 0);
      await expect(service.isRequired(realm(), IP, null)).resolves.toBe(true);
    });

    it('is required once the account reaches the threshold, from any IP', async () => {
      failures(0, 3);
      await expect(
        service.isRequired(realm(), '198.51.100.1', 'user-1'),
      ).resolves.toBe(true);
    });

    it('counts within failureResetTime, in the realm, up to the threshold only', async () => {
      jest.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z') });
      try {
        await service.isRequired(
          realm({ captchaLoginAfterFailures: 5 }),
          IP,
          'user-1',
        );
      } finally {
        jest.useRealTimers();
      }
      const since = new Date('2026-12-01T11:50:00Z');
      expect(prisma.loginFailure.count).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', ipAddress: IP, failedAt: { gte: since } },
        take: 5,
      });
      expect(prisma.loginFailure.count).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          userId: 'user-1',
          failedAt: { gte: since },
        },
        take: 5,
      });
    });

    it('does not count by IP when the client IP is unknown', async () => {
      failures(100, 0);
      await expect(service.isRequired(realm(), 'unknown', null)).resolves.toBe(
        false,
      );
      await expect(service.isRequired(realm(), undefined, null)).resolves.toBe(
        false,
      );
      expect(prisma.loginFailure.count).not.toHaveBeenCalled();
    });
  });

  describe('isRequiredFor', () => {
    it('looks the account up by its sign-in name', async () => {
      failures(0, 3);
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
      await expect(service.isRequiredFor(realm(), IP, 'alice')).resolves.toBe(
        true,
      );
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { realmId_username: { realmId: 'realm-1', username: 'alice' } },
      });
    });

    it('counts only the IP for an unknown username', async () => {
      failures(0, 3);
      await expect(service.isRequiredFor(realm(), IP, 'nobody')).resolves.toBe(
        false,
      );
    });
  });

  describe('enforce', () => {
    const enforce = (token: unknown, r = realm()) =>
      service.enforce(r, IP, 'user-1', token, 'idp.example.com');

    it('does not call the provider while no CAPTCHA is required', async () => {
      failures(2, 2);
      await expect(enforce(undefined)).resolves.toBeUndefined();
      expect(captcha.verifyToken).not.toHaveBeenCalled();
    });

    it('verifies the token for the login action on this host once required', async () => {
      failures(3, 0);
      await expect(enforce('tok')).resolves.toBeUndefined();
      expect(captcha.verifyToken).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'realm-1' }),
        'tok',
        {
          action: 'login',
          remoteIp: IP,
          expectedHostname: 'idp.example.com',
          unavailableMessage: LOGIN_CAPTCHA_UNAVAILABLE_MESSAGE,
        },
      );
    });

    it('answers a missing or refused token like a wrong password', async () => {
      failures(3, 0);
      captcha.verifyToken.mockRejectedValue(
        new BadRequestException('CAPTCHA required'),
      );
      const err = await enforce(undefined).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      expect((err as Error).message).toBe('Invalid credentials');
    });

    it('fails closed when the provider cannot be reached', async () => {
      failures(0, 3);
      captcha.verifyToken.mockRejectedValue(
        new ServiceUnavailableException('down'),
      );
      const err = await enforce('tok').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LoginCaptchaUnavailableException);
      expect((err as Error).message).toBe(LOGIN_CAPTCHA_UNAVAILABLE_MESSAGE);
    });
  });

  describe('enforceFor', () => {
    it('checks the account the sign-in name names', async () => {
      failures(0, 3);
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
      captcha.verifyToken.mockRejectedValue(
        new BadRequestException('CAPTCHA required'),
      );
      const err = await service
        .enforceFor(realm(), IP, 'alice', undefined, 'idp.example.com')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      expect((err as Error).message).toBe('Invalid credentials');
      expect(prisma.loginFailure.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'user-1' }),
        }),
      );
    });

    it('looks nothing up, and verifies nothing, with captchaOnLogin off', async () => {
      failures(100, 100);
      await expect(
        service.enforceFor(
          realm({ captchaOnLogin: false }),
          IP,
          'alice',
          undefined,
          'idp.example.com',
        ),
      ).resolves.toBeUndefined();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(captcha.verifyToken).not.toHaveBeenCalled();
    });
  });

  describe('hostedPageHostname', () => {
    it('is the hostname of BASE_URL, or nothing for an unparsable one', () => {
      expect(hostedPageHostname('https://idp.example.com:8443/base')).toBe(
        'idp.example.com',
      );
      expect(hostedPageHostname('not a url')).toBe('');
    });
  });

  describe('captchaTokenFrom', () => {
    const body = { 'h-captcha-response': 'hc', 'g-recaptcha-response': 'rc' };

    it("reads the realm provider's field only", () => {
      expect(captchaTokenFrom({ captchaProvider: 'hcaptcha' }, body)).toBe(
        'hc',
      );
      expect(captchaTokenFrom({ captchaProvider: 'recaptcha' }, body)).toBe(
        'rc',
      );
      expect(
        captchaTokenFrom({ captchaProvider: 'none' }, body),
      ).toBeUndefined();
    });
  });
});
