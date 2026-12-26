import type { Realm } from '@prisma/client';
import { SessionTerminationService } from './session-termination.service.js';
import { ThemeService } from '../theme/theme.service.js';
import { ThemeTemplateService } from '../theme/theme-template.service.js';
import { ThemeMessageService } from '../theme/theme-message.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';

describe('SessionTerminationService', () => {
  let service: SessionTerminationService;
  let prisma: any;
  let sessionsService: { revokeSession: jest.Mock };
  let sessionEvents: { emitSessionTerminated: jest.Mock };
  let emailService: { sendEmail: jest.Mock };
  let themeEmail: ThemeEmailService;

  const realm = {
    id: 'realm-1',
    name: 'test-realm',
    displayName: null,
    emailTheme: null,
    themeName: null,
    theme: {},
    defaultLocale: 'en',
    supportedLocales: [],
  } as unknown as Realm;

  beforeAll(async () => {
    // The bundled email theme, read from disk.
    const themes = new ThemeService(undefined as never);
    await themes.onModuleInit();
    themeEmail = new ThemeEmailService(
      themes,
      new ThemeTemplateService(themes),
      new ThemeMessageService(themes),
    );
  });

  const mockProfile = {
    sessionId: 'sess-1',
    realmId: 'realm-1',
    clientId: 'client-1',
    riskScore: 95,
    riskLevel: 'CRITICAL',
    terminationReason: null,
    session: {
      id: 'sess-1',
      userId: 'user-1',
      // As the token grants write it: the realm and client are the profile's.
      realmId: '',
      clientId: null,
      user: { username: 'alice', email: 'alice@example.com' },
    },
  };

  beforeEach(() => {
    prisma = {
      sessionRiskProfile: {
        findMany: jest.fn(),
        findUnique: jest.fn().mockResolvedValue(mockProfile),
        update: jest.fn().mockResolvedValue({}),
      },
      continuousRiskEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
      realm: {
        findUnique: jest.fn().mockResolvedValue(realm),
      },
    };
    sessionsService = { revokeSession: jest.fn().mockResolvedValue(undefined) };
    sessionEvents = { emitSessionTerminated: jest.fn() };
    emailService = { sendEmail: jest.fn().mockResolvedValue(undefined) };

    service = new SessionTerminationService(
      prisma,
      sessionsService as any,
      sessionEvents as any,
      emailService as any,
      themeEmail,
    );
  });

  it('audits a policy termination after the OAuth deletion cascades to the profile', async () => {
    prisma.sessionRiskProfile.findMany.mockResolvedValue([
      {
        ...mockProfile,
        riskScore: 15,
        riskLevel: 'LOW',
        terminationReason: 'Risk policy matched',
      },
    ]);
    await service.checkAndTerminateSessions();
    expect(sessionsService.revokeSession).toHaveBeenCalledWith(
      null,
      'sess-1',
      'oauth',
    );
    expect(prisma.sessionRiskProfile.update).not.toHaveBeenCalled();
    expect(prisma.continuousRiskEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'TERMINATE_SESSION',
        triggerReason: 'Risk policy matched',
        riskScoreAfter: 15,
      }),
    });
    expect(sessionEvents.emitSessionTerminated).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed revocation pending without announcing success or targeting an SSO session', async () => {
    sessionsService.revokeSession.mockRejectedValue(new Error('unavailable'));
    await expect(service.terminateSessionById('sess-1')).rejects.toThrow(
      'unavailable',
    );
    expect(sessionsService.revokeSession).toHaveBeenCalledTimes(1);
    expect(prisma.sessionRiskProfile.update).not.toHaveBeenCalled();
    expect(prisma.continuousRiskEvent.create).not.toHaveBeenCalled();
    expect(sessionEvents.emitSessionTerminated).not.toHaveBeenCalled();
    expect(emailService.sendEmail).not.toHaveBeenCalled();
  });

  describe('terminateSessionById', () => {
    it('pushes a session.terminated event to the affected user over the realtime gateway', async () => {
      await service.terminateSessionById(
        'sess-1',
        'Impossible travel detected',
      );

      expect(sessionEvents.emitSessionTerminated).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({
          sessionId: 'sess-1',
          reason: 'Impossible travel detected',
          timestamp: expect.any(String),
        }),
      );
    });

    it('falls back to the profile termination reason when none is given', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...mockProfile,
        terminationReason: 'Stored reason',
      });

      await service.terminateSessionById('sess-1');

      expect(sessionEvents.emitSessionTerminated).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ reason: 'Stored reason' }),
      );
    });

    it('throws if no risk profile exists for the session', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue(null);

      await expect(service.terminateSessionById('missing')).rejects.toThrow(
        'Session risk profile not found for session: missing',
      );
      expect(sessionEvents.emitSessionTerminated).not.toHaveBeenCalled();
    });

    it('revokes the session via SessionsService', async () => {
      await service.terminateSessionById('sess-1');

      expect(sessionsService.revokeSession).toHaveBeenCalledWith(
        null,
        'sess-1',
        'oauth',
      );
    });

    it("files the audit event under the profile's realm and client", async () => {
      await service.terminateSessionById('sess-1');

      expect(prisma.continuousRiskEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          clientId: 'client-1',
          action: 'TERMINATE_SESSION',
        }),
      });
    });

    it('emails the affected user with the realm name resolved from realmId', async () => {
      await service.terminateSessionById(
        'sess-1',
        'Impossible travel detected',
      );

      expect(prisma.realm.findUnique).toHaveBeenCalledWith({
        where: { id: 'realm-1' },
      });
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        'test-realm',
        'alice@example.com',
        'Your session was ended',
        expect.stringContaining('Impossible travel detected'),
      );
    });

    it('escapes the username and reason in the email body', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...mockProfile,
        session: {
          ...mockProfile.session,
          user: {
            username: '<script>alert(1)</script>',
            email: 'alice@example.com',
          },
        },
      });

      await service.terminateSessionById(
        'sess-1',
        '<img src=x onerror=alert(1)>',
      );

      const html = emailService.sendEmail.mock.calls[0][3] as string;
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('<img src=x onerror=alert(1)>');
      expect(html).toContain('&lt;script&gt;');
    });

    it("writes the email in the user's language, with the server's reason translated", async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...realm,
        supportedLocales: ['en', 'fr', 'ar'],
      });
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...mockProfile,
        terminationReason: 'Critical risk detected',
        session: {
          ...mockProfile.session,
          user: { username: 'alice', email: 'alice@example.com', locale: 'fr' },
        },
      });

      await service.terminateSessionById('sess-1');

      const [, , subject, html] = emailService.sendEmail.mock.calls[0] as [
        string,
        string,
        string,
        string,
      ];
      expect(subject).toBe('Votre session a été fermée');
      expect(html).toContain('lang="fr"');
      expect(html).toContain('Risque critique détecté');
      expect(html).toContain('Bonjour alice,');
      expect(html).not.toContain('Critical risk detected');
    });

    it('writes Arabic right to left', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        ...realm,
        defaultLocale: 'ar',
      });
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...mockProfile,
        session: {
          ...mockProfile.session,
          user: { username: 'alice', email: 'alice@example.com', locale: null },
        },
      });

      await service.terminateSessionById(
        'sess-1',
        'Critical risk threshold exceeded',
      );

      const [, , subject, html] = emailService.sendEmail.mock.calls[0] as [
        string,
        string,
        string,
        string,
      ];
      expect(subject).toBe('تم إنهاء جلستك');
      expect(html).toContain('dir="rtl"');
      expect(html).toContain('تم تجاوز حدّ الخطر البالغ');
    });

    it("sends an administrator's own reason as written", async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...mockProfile,
        session: {
          ...mockProfile.session,
          user: { username: 'alice', email: 'alice@example.com', locale: 'de' },
        },
      });

      await service.terminateSessionById('sess-1', 'Stolen laptop');

      const [, , subject, html] = emailService.sendEmail.mock.calls[0] as [
        string,
        string,
        string,
        string,
      ];
      expect(subject).toBe('Ihre Sitzung wurde beendet');
      expect(html).toContain('Stolen laptop');
    });

    it('does not email when the user has no email on file', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...mockProfile,
        session: {
          ...mockProfile.session,
          user: { username: 'alice', email: null },
        },
      });

      await service.terminateSessionById('sess-1');

      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    it('does not throw and still completes termination when the email send fails', async () => {
      emailService.sendEmail.mockRejectedValue(new Error('SMTP down'));

      await expect(
        service.terminateSessionById('sess-1'),
      ).resolves.toBeUndefined();
      expect(sessionEvents.emitSessionTerminated).toHaveBeenCalled();
    });

    it('skips the email silently if the realm cannot be resolved', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(
        service.terminateSessionById('sess-1'),
      ).resolves.toBeUndefined();
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });
  });
});
