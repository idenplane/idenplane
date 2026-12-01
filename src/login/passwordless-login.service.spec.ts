import { createHash, randomBytes } from 'node:crypto';
import type { Realm, User } from '@prisma/client';
import {
  PASSWORDLESS_MAX_CODE_ATTEMPTS,
  PASSWORDLESS_TXN_TYPE,
  PasswordlessLoginService,
  passwordlessSentMessage,
} from './passwordless-login.service.js';

/** `pending_actions` in memory, with the conditional writes the service uses. */
class FakePendingActions {
  rows = new Map<string, any>();

  findUnique = jest.fn(async ({ where }: any) => {
    if (where.id) return this.rows.get(where.id) ?? null;
    return (
      [...this.rows.values()].find((r) => r.tokenHash === where.tokenHash) ??
      null
    );
  });

  create = jest.fn(async ({ data }: any) => {
    const row = { attempts: 0, ...data };
    this.rows.set(data.id, row);
    return row;
  });

  private matches(row: any, where: any): boolean {
    if (!row || row.type !== where.type) return false;
    if (where.attempts?.lt !== undefined && !(row.attempts < where.attempts.lt))
      return false;
    if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt))
      return false;
    return true;
  }

  updateMany = jest.fn(async ({ where, data }: any) => {
    const row = this.rows.get(where.id);
    if (!this.matches(row, where)) return { count: 0 };
    if (data.attempts?.increment) row.attempts += data.attempts.increment;
    return { count: 1 };
  });

  deleteMany = jest.fn(async ({ where }: any) => {
    const row = this.rows.get(where.id);
    if (!this.matches(row, where)) return { count: 0 };
    this.rows.delete(where.id);
    return { count: 1 };
  });
}

describe('PasswordlessLoginService', () => {
  const realm = {
    id: 'realm-1',
    name: 'acme',
    magicLinkEnabled: true,
    emailOtpLoginEnabled: true,
    magicLinkExpirySeconds: 300,
    magicLinkRateLimitPerEmail: 5,
    magicLinkRateLimitWindowSeconds: 900,
    magicLinkEmailSubject: null,
    magicLinkEmailTemplate: null,
  } as unknown as Realm;
  const user = {
    id: 'user-1',
    realmId: 'realm-1',
    username: 'jane',
    email: 'Jane@Example.com',
    emailVerified: true,
    enabled: true,
  } as unknown as User;

  let pending: FakePendingActions;
  let prisma: any;
  let email: { sendEmail: jest.Mock; isConfigured: jest.Mock };
  let themeEmail: any;
  let rateLimit: { checkIpLimit: jest.Mock };
  let bruteForce: { checkLocked: jest.Mock; recordIpFailure: jest.Mock };
  let magicLinks: { emailLimitReached: jest.Mock; renderLinkEmail: jest.Mock };
  let service: PasswordlessLoginService;

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    pending = new FakePendingActions();
    prisma = {
      pendingAction: pending,
      magicLinkRequest: {
        create: jest.fn().mockResolvedValue({ id: 'req-1' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: { findUnique: jest.fn(), findMany: jest.fn() },
    };
    email = {
      sendEmail: jest.fn().mockResolvedValue(undefined),
      isConfigured: jest.fn().mockResolvedValue(true),
    };
    themeEmail = {
      localeFor: jest.fn().mockResolvedValue('de'),
      renderEmail: jest.fn(
        (_realm: Realm, _name: string, data: { code: string }) =>
          `<p class="code">${data.code}</p>`,
      ),
      getSubject: jest.fn().mockReturnValue('Ihr Anmeldecode'),
    };
    rateLimit = {
      checkIpLimit: jest.fn().mockResolvedValue({ allowed: true }),
    };
    bruteForce = {
      checkLocked: jest.fn().mockReturnValue({ locked: false }),
      recordIpFailure: jest.fn().mockResolvedValue(undefined),
    };
    magicLinks = {
      emailLimitReached: jest.fn().mockResolvedValue(false),
      renderLinkEmail: jest.fn(
        async (_r: Realm, _u: string, _e: string, url: string) => ({
          subject: 'Sign in',
          html: `<a href="${url}">Sign in</a>`,
        }),
      ),
    };
    const crypto = {
      generateSecret: (bytes = 32) => randomBytes(bytes).toString('hex'),
      hmac: (purpose: string, data: string) =>
        createHash('sha256').update(`${purpose}|${data}`).digest('hex'),
    };
    service = new PasswordlessLoginService(
      prisma,
      crypto as any,
      email as any,
      themeEmail,
      rateLimit as any,
      bruteForce as any,
      magicLinks as any,
    );
  });

  const start = (method: 'link' | 'code', who: User | null = user) =>
    service.start({
      realm,
      method,
      user: who,
      oauthParams: { client_id: 'app', state: 's1' },
      rememberMe: true,
      ipAddress: '203.0.113.7',
    });

  const sentCode = () => {
    const html = email.sendEmail.mock.calls.at(-1)?.[3] as string;
    return /<p class="code">(\d+)<\/p>/.exec(html)![1];
  };
  const sentLinkToken = () => {
    const html = email.sendEmail.mock.calls.at(-1)?.[3] as string;
    return /token=([^"]+)"/.exec(html)![1];
  };

  describe('offered', () => {
    it('offers each method only where it is on and email can be sent', async () => {
      await expect(service.offered(realm)).resolves.toEqual({
        link: true,
        code: true,
      });
      email.isConfigured.mockResolvedValue(false);
      await expect(service.offered(realm)).resolves.toEqual({
        link: false,
        code: false,
      });
      email.isConfigured.mockResolvedValue(true);
      await expect(
        service.offered({ ...realm, emailOtpLoginEnabled: false } as Realm),
      ).resolves.toEqual({ link: true, code: false });
    });

    it('needs no lookup when neither method is on', async () => {
      await expect(
        service.offered({
          ...realm,
          magicLinkEnabled: false,
          emailOtpLoginEnabled: false,
        } as Realm),
      ).resolves.toEqual({ link: false, code: false });
      expect(email.isConfigured).not.toHaveBeenCalled();
    });
  });

  it('bounds the lifetime between one minute and one hour', () => {
    const at = (s: number) =>
      PasswordlessLoginService.expirySeconds({
        magicLinkExpirySeconds: s,
      } as Realm);
    expect(at(10)).toBe(60);
    expect(at(300)).toBe(300);
    expect(at(86400)).toBe(3600);
  });

  describe('start', () => {
    it('emails a code in the user’s language and stores only keyed hashes', async () => {
      const { browserToken, txn } = await start('code');
      await flush();

      expect(email.sendEmail).toHaveBeenCalledWith(
        'acme',
        'Jane@Example.com',
        'Ihr Anmeldecode',
        expect.any(String),
      );
      expect(themeEmail.localeFor).toHaveBeenCalledWith(realm, {
        userId: 'user-1',
      });
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        realm,
        'email-otp',
        expect.objectContaining({ minutes: 5, passwordless: true }),
        'de',
      );
      const code = sentCode();
      expect(code).toMatch(/^\d{6}$/);
      const row = pending.rows.get(txn.id);
      expect(row.type).toBe(PASSWORDLESS_TXN_TYPE);
      expect(JSON.stringify(row)).not.toContain(code);
      expect(JSON.stringify(row)).not.toContain(browserToken);
      expect(row.data).toMatchObject({
        method: 'code',
        userId: 'user-1',
        oauthParams: { client_id: 'app', state: 's1' },
        rememberMe: true,
      });
      // Counted towards the per-address limit shared with the API.
      expect(prisma.magicLinkRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          userId: 'user-1',
          email: 'jane@example.com',
        }),
      });
    });

    it('emails a link to this server through the magic-link email', async () => {
      const { txn } = await start('link');
      await flush();
      const token = sentLinkToken();
      expect(token.startsWith(`${txn.id}.`)).toBe(true);
      expect(magicLinks.renderLinkEmail).toHaveBeenCalledWith(
        realm,
        'user-1',
        'Jane@Example.com',
        `http://localhost:3000/realms/acme/login/passwordless/link?token=${token}`,
      );
      expect(JSON.stringify(pending.rows.get(txn.id))).not.toContain(
        token.split('.')[1],
      );
    });

    it.each([
      ['no account', null],
      ['a disabled account', { ...user, enabled: false }],
      ['an unverified address', { ...user, emailVerified: false }],
      ['an account without an address', { ...user, email: null }],
    ])(
      'sends nothing for %s, yet starts a sign-in all the same',
      async (_label, who) => {
        const { browserToken, txn } = await start('code', who as User | null);
        await flush();
        expect(browserToken).toMatch(/^[0-9a-f]{64}$/);
        expect(email.sendEmail).not.toHaveBeenCalled();
        expect(prisma.magicLinkRequest.create).not.toHaveBeenCalled();
        expect(pending.rows.get(txn.id).data).toMatchObject({
          userId: null,
          codeHash: null,
        });
      },
    );

    it('sends nothing to a locked account or over the per-address limit', async () => {
      bruteForce.checkLocked.mockReturnValueOnce({ locked: true });
      await start('link');
      magicLinks.emailLimitReached.mockResolvedValueOnce(true);
      await start('link');
      await flush();
      expect(email.sendEmail).not.toHaveBeenCalled();
      expect(magicLinks.emailLimitReached).toHaveBeenCalledWith(
        realm,
        'jane@example.com',
        expect.any(Date),
      );
    });

    it('does not fail the request when the email cannot be sent', async () => {
      email.sendEmail.mockRejectedValue(new Error('SMTP down'));
      await expect(start('code')).resolves.toBeDefined();
      await flush();
    });
  });

  describe('verifyCode', () => {
    it('accepts the emailed code once', async () => {
      const { browserToken } = await start('code');
      await flush();
      const code = sentCode();

      const ok = await service.verifyCode(realm, browserToken, code);
      expect(ok).toMatchObject({ kind: 'ok' });
      if (ok.kind !== 'ok') throw new Error('not ok');
      expect(ok.txn.data.userId).toBe('user-1');
      expect(prisma.magicLinkRequest.updateMany).toHaveBeenCalledWith({
        where: { id: 'req-1', status: 'PENDING' },
        data: { status: 'COMPLETED', completedAt: expect.any(Date) },
      });

      await expect(
        service.verifyCode(realm, browserToken, code),
      ).resolves.toEqual({ kind: 'missing' });
    });

    it('counts wrong codes and ends the sign-in at the limit', async () => {
      const { browserToken } = await start('code');
      await flush();
      const code = sentCode();
      const wrong = code === '000000' ? '111111' : '000000';

      for (let i = 1; i < PASSWORDLESS_MAX_CODE_ATTEMPTS; i++) {
        const r = await service.verifyCode(realm, browserToken, wrong);
        expect(r.kind).toBe('invalid');
        if (r.kind === 'invalid') expect(r.txn.attempts).toBe(i);
      }
      const last = await service.verifyCode(realm, browserToken, wrong);
      expect(last.kind).toBe('locked');
      // The right code no longer works either.
      await expect(
        service.verifyCode(realm, browserToken, code),
      ).resolves.toEqual({ kind: 'missing' });
    });

    it('refuses an expired code', async () => {
      const { browserToken } = await start('code');
      await flush();
      const code = sentCode();
      const later = new Date(Date.now() + 301 * 1000);
      const r = await service.verifyCode(realm, browserToken, code, later);
      expect(r.kind).toBe('expired');
    });

    it('accepts no code for a sign-in that sent none', async () => {
      const { browserToken } = await start('code', null);
      for (const guess of ['000000', '123456', '']) {
        const r = await service.verifyCode(realm, browserToken, guess);
        expect(r.kind).toBe('invalid');
      }
    });

    it('needs the browser that asked, in the same realm', async () => {
      const { browserToken } = await start('code');
      await flush();
      const code = sentCode();
      await expect(
        service.verifyCode(realm, 'f'.repeat(64), code),
      ).resolves.toEqual({ kind: 'missing' });
      await expect(service.verifyCode(realm, undefined, code)).resolves.toEqual(
        { kind: 'missing' },
      );
      await expect(
        service.verifyCode(
          { ...realm, id: 'realm-2' } as Realm,
          browserToken,
          code,
        ),
      ).resolves.toEqual({ kind: 'missing' });
    });

    it('is not a link sign-in', async () => {
      const { browserToken } = await start('link');
      await expect(
        service.verifyCode(realm, browserToken, '123456'),
      ).resolves.toEqual({ kind: 'missing' });
    });
  });

  describe('links', () => {
    it('finds a link without using it, then uses it once', async () => {
      await start('link');
      await flush();
      const token = sentLinkToken();

      expect(await service.findByLink(realm, token)).not.toBeNull();
      expect(await service.findByLink(realm, token)).not.toBeNull();

      const used = await service.claimLink(realm, token);
      expect(used?.data).toMatchObject({ userId: 'user-1', rememberMe: true });
      expect(await service.claimLink(realm, token)).toBeNull();
      expect(await service.findByLink(realm, token)).toBeNull();
    });

    it('refuses an expired, altered or foreign link', async () => {
      const { txn } = await start('link');
      await flush();
      const token = sentLinkToken();
      const later = new Date(Date.now() + 301 * 1000);
      expect(await service.claimLink(realm, token, later)).toBeNull();

      const altered = `${txn.id}.${'0'.repeat(64)}`;
      expect(await service.claimLink(realm, altered)).toBeNull();
      expect(
        await service.claimLink({ ...realm, id: 'realm-2' } as Realm, token),
      ).toBeNull();
      for (const bad of [undefined, '', 'abc', `${token}x`]) {
        expect(await service.findByLink(realm, bad)).toBeNull();
      }
      // Still usable by its owner.
      expect(await service.claimLink(realm, token)).not.toBeNull();
    });

    it('cannot use a code sign-in as a link', async () => {
      const { txn } = await start('code');
      const token = `${txn.id}.${'a'.repeat(64)}`;
      expect(await service.findByLink(realm, token)).toBeNull();
    });
  });

  it('says the same thing whether or not an email went out', () => {
    expect(passwordlessSentMessage('link')).toMatch(/If an account matches/);
    expect(passwordlessSentMessage('code')).toMatch(/If an account matches/);
  });

  it('counts a wrong code against the IP', async () => {
    await service.recordWrongCode(realm, '203.0.113.7');
    expect(bruteForce.recordIpFailure).toHaveBeenCalledWith(
      realm,
      '203.0.113.7',
    );
  });
});
