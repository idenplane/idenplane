// Mock JwkService module to avoid importing jose (ESM-only)
jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

// Mock nodemailer before importing anything that uses it
const mockSendMail = jest.fn().mockResolvedValue({ messageId: 'test-id' });
jest.mock('nodemailer', () => ({
  createTransport: jest.fn().mockReturnValue({
    sendMail: mockSendMail,
  }),
}));

// Mock fetch for HTTP-based providers
const mockFetch = jest.fn();
global.fetch = mockFetch as unknown as typeof fetch;

import * as nodemailer from 'nodemailer';
import { EmailService } from './email.service.js';
import {
  EmailDeliveryException,
  safeEmailDeliveryMessage,
} from './email-delivery.exception.js';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';

const fullSmtpRealm = {
  emailProvider: 'smtp',
  emailProviderConfig: null,
  smtpHost: 'smtp.example.com',
  smtpPort: 465,
  smtpUser: 'user@example.com',
  smtpPassword: 'secret',
  smtpFrom: 'admin@example.com',
  smtpSecure: true,
};

describe('EmailService', () => {
  let service: EmailService;
  let prisma: MockPrismaService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSendMail.mockResolvedValue({ messageId: 'test-id' });
    mockFetch.mockResolvedValue({ ok: true, text: async () => '' });
    prisma = createMockPrismaService();
    // A real CryptoService (not a mock): its decryptSecret() tolerantly
    // falls back to the raw value for legacy plaintext, which is exactly
    // what these fixtures represent (secrets as stored before this fix).
    service = new EmailService(prisma as any, new CryptoService());
  });

  // ─── isConfigured ──────────────────────────────────────────

  describe('isConfigured', () => {
    it('should return true when emailProvider is smtp and smtpHost is set', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: 'smtp',
        smtpHost: 'smtp.example.com',
      });

      expect(await service.isConfigured('my-realm')).toBe(true);
    });

    it('should return true when emailProvider is null and smtpHost is set (legacy)', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: null,
        smtpHost: 'smtp.example.com',
      });

      expect(await service.isConfigured('my-realm')).toBe(true);
    });

    it('should return false when emailProvider is smtp and smtpHost is null', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: 'smtp',
        smtpHost: null,
      });

      expect(await service.isConfigured('my-realm')).toBe(false);
    });

    it('should return false when emailProvider is none', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: 'none',
        smtpHost: 'smtp.example.com',
      });

      expect(await service.isConfigured('my-realm')).toBe(false);
    });

    it('should return true when emailProvider is resend', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: 'resend',
        smtpHost: null,
      });

      expect(await service.isConfigured('my-realm')).toBe(true);
    });

    it('should return false when realm is not found', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      expect(await service.isConfigured('non-existent')).toBe(false);
    });
  });

  // ─── sendEmail (SMTP) ─────────────────────────────────────

  describe('sendEmail via SMTP', () => {
    it('should return early when smtpHost is not set', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...fullSmtpRealm,
        smtpHost: null,
      });

      await expect(
        service.sendEmail('my-realm', 'to@test.com', 'Subject', '<p>Body</p>'),
      ).resolves.toBeUndefined();

      expect(nodemailer.createTransport).not.toHaveBeenCalled();
    });

    it('should return early when emailProvider is none', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...fullSmtpRealm,
        emailProvider: 'none',
      });

      await expect(
        service.sendEmail('my-realm', 'to@test.com', 'Subject', '<p>Body</p>'),
      ).resolves.toBeUndefined();

      expect(nodemailer.createTransport).not.toHaveBeenCalled();
    });

    it('should return early when realm is not found', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(
        service.sendEmail('missing', 'to@test.com', 'Subject', '<p>Body</p>'),
      ).resolves.toBeUndefined();

      expect(nodemailer.createTransport).not.toHaveBeenCalled();
    });

    it('should create SMTP transporter with correct config', async () => {
      prisma.realm.findUnique.mockResolvedValue(fullSmtpRealm);

      await service.sendEmail('my-realm', 'to@test.com', 'Hello', '<p>Hi</p>');

      expect(nodemailer.createTransport).toHaveBeenCalledWith({
        host: 'smtp.example.com',
        port: 465,
        secure: true,
        auth: { user: 'user@example.com', pass: 'secret' },
      });
    });

    it('should call sendMail with from, to, subject, html', async () => {
      prisma.realm.findUnique.mockResolvedValue(fullSmtpRealm);

      await service.sendEmail('my-realm', 'to@test.com', 'Hello', '<p>Hi</p>');

      expect(mockSendMail).toHaveBeenCalledWith({
        from: 'admin@example.com',
        to: 'to@test.com',
        subject: 'Hello',
        html: '<p>Hi</p>',
      });
    });

    it('should default from address to noreply@host when smtpFrom is null', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...fullSmtpRealm,
        smtpFrom: null,
      });

      await service.sendEmail('my-realm', 'to@test.com', 'Test', '<p>Test</p>');

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({ from: 'noreply@smtp.example.com' }),
      );
    });

    it('should omit auth when smtpUser is not set', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...fullSmtpRealm,
        smtpUser: null,
        smtpPassword: null,
      });

      await service.sendEmail('my-realm', 'to@test.com', 'Test', '<p>Test</p>');

      expect(nodemailer.createTransport).toHaveBeenCalledWith(
        expect.objectContaining({ auth: undefined }),
      );
    });

    it('should default port to 587 when smtpPort is null', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...fullSmtpRealm,
        smtpPort: null,
      });

      await service.sendEmail('my-realm', 'to@test.com', 'Test', '<p>Test</p>');

      expect(nodemailer.createTransport).toHaveBeenCalledWith(
        expect.objectContaining({ port: 587 }),
      );
    });

    it('should use empty string for password when smtpUser is set but smtpPassword is null', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...fullSmtpRealm,
        smtpPassword: null,
      });

      await service.sendEmail('my-realm', 'to@test.com', 'Test', '<p>Test</p>');

      expect(nodemailer.createTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: { user: 'user@example.com', pass: '' },
        }),
      );
    });

    it('should decrypt an encrypted smtpPassword before use', async () => {
      const crypto = new CryptoService();
      prisma.realm.findUnique.mockResolvedValue({
        ...fullSmtpRealm,
        smtpPassword: crypto.encrypt('secret'),
      });

      await service.sendEmail('my-realm', 'to@test.com', 'Test', '<p>Test</p>');

      expect(nodemailer.createTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: { user: 'user@example.com', pass: 'secret' },
        }),
      );
    });
  });

  // ─── sendEmail (Resend) ───────────────────────────────────

  describe('sendEmail via Resend', () => {
    const resendRealm = {
      emailProvider: 'resend',
      emailProviderConfig: {
        resend: { apiKey: 're_test123', from: 'hello@example.com' },
      },
      smtpHost: null,
      smtpPort: null,
      smtpUser: null,
      smtpPassword: null,
      smtpFrom: null,
      smtpSecure: false,
    };

    it('should POST to Resend API with correct payload', async () => {
      prisma.realm.findUnique.mockResolvedValue(resendRealm);

      await service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.resend.com/emails',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Bearer re_test123',
            'Content-Type': 'application/json',
          }),
        }),
      );
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toMatchObject({
        from: 'hello@example.com',
        to: 'to@test.com',
        subject: 'Hi',
      });
    });

    it('should throw when Resend API returns non-ok response', async () => {
      prisma.realm.findUnique.mockResolvedValue(resendRealm);
      mockFetch.mockResolvedValue({
        ok: false,
        status: 422,
        text: async () => 'Invalid',
      });

      await expect(
        service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>'),
      ).rejects.toThrow('Resend API error 422');
    });

    it('should not call nodemailer when using Resend', async () => {
      prisma.realm.findUnique.mockResolvedValue(resendRealm);

      await service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>');

      expect(nodemailer.createTransport).not.toHaveBeenCalled();
    });

    it('should decrypt an encrypted Resend apiKey before use', async () => {
      const crypto = new CryptoService();
      prisma.realm.findUnique.mockResolvedValue({
        ...resendRealm,
        emailProviderConfig: {
          resend: {
            apiKey: crypto.encrypt('re_test123'),
            from: 'hello@example.com',
          },
        },
      });

      await service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.resend.com/emails',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer re_test123',
          }),
        }),
      );
    });
  });

  // ─── sendEmail (SendGrid) ─────────────────────────────────

  describe('sendEmail via SendGrid', () => {
    const sendgridRealm = {
      emailProvider: 'sendgrid',
      emailProviderConfig: {
        sendgrid: { apiKey: 'SG.test', from: 'hello@example.com' },
      },
      smtpHost: null,
      smtpPort: null,
      smtpUser: null,
      smtpPassword: null,
      smtpFrom: null,
      smtpSecure: false,
    };

    it('should POST to SendGrid API with correct payload', async () => {
      prisma.realm.findUnique.mockResolvedValue(sendgridRealm);

      await service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.sendgrid.com/v3/mail/send',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ Authorization: 'Bearer SG.test' }),
        }),
      );
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.personalizations[0].to[0].email).toBe('to@test.com');
      expect(body.from.email).toBe('hello@example.com');
    });
  });

  // ─── sendEmail (Mailgun) ──────────────────────────────────

  describe('sendEmail via Mailgun', () => {
    const mailgunRealm = {
      emailProvider: 'mailgun',
      emailProviderConfig: {
        mailgun: {
          apiKey: 'key-abc',
          domain: 'mg.example.com',
          from: 'hello@mg.example.com',
          region: 'us',
        },
      },
      smtpHost: null,
      smtpPort: null,
      smtpUser: null,
      smtpPassword: null,
      smtpFrom: null,
      smtpSecure: false,
    };

    it('should POST to Mailgun API with correct URL', async () => {
      prisma.realm.findUnique.mockResolvedValue(mailgunRealm);

      await service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.mailgun.net/v3/mg.example.com/messages',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('should use EU base URL when region is eu', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...mailgunRealm,
        emailProviderConfig: {
          mailgun: {
            apiKey: 'key-abc',
            domain: 'mg.example.com',
            from: 'hello@mg.example.com',
            region: 'eu',
          },
        },
      });

      await service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.eu.mailgun.net/v3/mg.example.com/messages',
        expect.anything(),
      );
    });
  });

  // ─── sendEmail (Postmark) ─────────────────────────────────

  describe('sendEmail via Postmark', () => {
    const postmarkRealm = {
      emailProvider: 'postmark',
      emailProviderConfig: {
        postmark: { serverToken: 'tok-abc', from: 'hello@example.com' },
      },
      smtpHost: null,
      smtpPort: null,
      smtpUser: null,
      smtpPassword: null,
      smtpFrom: null,
      smtpSecure: false,
    };

    it('should POST to Postmark API with correct headers and payload', async () => {
      prisma.realm.findUnique.mockResolvedValue(postmarkRealm);

      await service.sendEmail('my-realm', 'to@test.com', 'Hi', '<p>Hello</p>');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.postmarkapp.com/email',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'X-Postmark-Server-Token': 'tok-abc',
          }),
        }),
      );
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body.To).toBe('to@test.com');
      expect(body.From).toBe('hello@example.com');
    });
  });

  // ─── sendTestEmail / sendTestMessage ───────────────────────

  describe('sendTestEmail', () => {
    it('sends to the realm sender address and resolves with success', async () => {
      prisma.realm.findUnique.mockResolvedValue(fullSmtpRealm);

      const result = await service.sendTestEmail('my-realm');

      expect(result).toEqual({ success: true });
      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'admin@example.com' }),
      );
    });

    it('is a 400 when the provider is not configured', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: 'none',
        emailProviderConfig: null,
        smtpHost: null,
        smtpPort: null,
        smtpUser: null,
        smtpPassword: null,
        smtpFrom: null,
        smtpSecure: false,
      });

      await expect(service.sendTestEmail('my-realm')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it('is a 502 with a safe message when sending fails', async () => {
      prisma.realm.findUnique.mockResolvedValue(fullSmtpRealm);
      mockSendMail.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:465'), {
          code: 'ECONNECTION',
        }),
      );

      const err = await service.sendTestEmail('my-realm').catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryException);
      expect(err.getStatus()).toBe(502);
      expect(err.message).toMatch(/could not connect to the mail server/);
      expect(err.message).not.toContain('10.0.0.5');
    });

    it('resolves with success for an API provider', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: 'resend',
        emailProviderConfig: {
          resend: { apiKey: 're_test123', from: 'hello@example.com' },
        },
        smtpHost: null,
        smtpPort: null,
        smtpUser: null,
        smtpPassword: null,
        smtpFrom: null,
        smtpSecure: false,
      });

      const result = await service.sendTestEmail('my-realm');

      expect(result).toEqual({ success: true });
    });
  });

  describe('sendTestMessage', () => {
    it('sends to the given recipient', async () => {
      prisma.realm.findUnique.mockResolvedValue(fullSmtpRealm);

      await service.sendTestMessage(
        'my-realm',
        'to@test.com',
        'Hi',
        '<p>x</p>',
      );

      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'to@test.com', subject: 'Hi' }),
      );
    });

    it('is a 404 for an unknown realm', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(
        service.sendTestMessage('nope', 'to@test.com', 'Hi', '<p>x</p>'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('never returns the SMTP password, server reply or stack', async () => {
      prisma.realm.findUnique.mockResolvedValue(fullSmtpRealm);
      const providerError = Object.assign(
        new Error(
          'Invalid login: 535 5.7.8 auth failed for user@example.com with password secret',
        ),
        { code: 'EAUTH', responseCode: 535 },
      );
      mockSendMail.mockRejectedValue(providerError);

      const err = await service
        .sendTestMessage('my-realm', 'to@test.com', 'Hi', '<p>x</p>')
        .catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryException);
      const body = JSON.stringify(err.getResponse());
      expect(body).toMatch(/rejected the credentials/);
      for (const leak of ['secret', '535', 'user@example.com', '    at ']) {
        expect(body).not.toContain(leak);
      }
      expect(err.getResponse()).not.toHaveProperty('stack');
    });

    it('maps an API provider 401 to a credentials message', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        emailProvider: 'sendgrid',
        emailProviderConfig: {
          sendgrid: { apiKey: 'SG.key', from: 'hello@example.com' },
        },
        smtpHost: null,
        smtpPort: null,
        smtpUser: null,
        smtpPassword: null,
        smtpFrom: null,
        smtpSecure: false,
      });
      mockFetch.mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => '{"errors":[{"message":"bad key SG.key"}]}',
      });

      const err = await service
        .sendTestMessage('my-realm', 'to@test.com', 'Hi', '<p>x</p>')
        .catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryException);
      expect(err.message).toMatch(/rejected the credentials/);
      expect(err.message).not.toContain('SG.key');
    });
  });

  describe('sendSmtpTestMessage', () => {
    const config = {
      host: 'smtp.example.com',
      port: 587,
      user: 'mailer',
      password: 'pw',
      from: 'no@example.com',
      secure: false,
    };

    it('sends through the given SMTP settings', async () => {
      await service.sendSmtpTestMessage(
        config,
        'to@test.com',
        'Hi',
        '<p>x</p>',
      );

      expect(nodemailer.createTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp.example.com',
          port: 587,
          secure: false,
          auth: { user: 'mailer', pass: 'pw' },
        }),
      );
      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'no@example.com',
          to: 'to@test.com',
          subject: 'Hi',
        }),
      );
      expect(prisma.realm.findUnique).not.toHaveBeenCalled();
    });

    it('is a 400 without a host', async () => {
      await expect(
        service.sendSmtpTestMessage(
          { ...config, host: '' },
          'to@test.com',
          'Hi',
          '<p>x</p>',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it('is a 502 without the server reply when sending fails', async () => {
      mockSendMail.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:587'), {
          code: 'ECONNECTION',
        }),
      );

      const err = await service
        .sendSmtpTestMessage(config, 'to@test.com', 'Hi', '<p>x</p>')
        .catch((e) => e);

      expect(err).toBeInstanceOf(EmailDeliveryException);
      expect(err.message).not.toContain('10.0.0.5');
    });
  });

  describe('safeEmailDeliveryMessage', () => {
    it.each([
      [{ code: 'EENVELOPE' }, /sender or recipient address is not valid, or/],
      [{ code: 'ETIMEDOUT' }, /could not connect/],
      [new Error('Postmark API error 422: {"Message":"x"}'), /did not accept/],
      ['a string', /did not accept/],
      [null, /did not accept/],
    ])('%p', (err, expected) => {
      expect(safeEmailDeliveryMessage(err)).toMatch(expected);
    });
  });
});
