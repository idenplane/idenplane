import { ThemeEmailService, withLanguage } from './theme-email.service.js';

jest.mock('fs', () => ({
  readFileSync: jest.fn().mockReturnValue('Hello {{username}}, visit {{url}}'),
}));

import { readFileSync } from 'fs';
const mockedReadFileSync = readFileSync as jest.MockedFunction<
  typeof readFileSync
>;

describe('ThemeEmailService', () => {
  let service: ThemeEmailService;
  let themeService: {
    getRealmThemeName: jest.Mock;
    resolveColors: jest.Mock;
  };
  let templateService: {
    resolve: jest.Mock;
  };
  let messageService: {
    getMessages: jest.Mock;
  };

  const mockRealm = {
    name: 'test-realm',
    displayName: 'Test Realm',
    theme: {},
  } as any;

  beforeEach(() => {
    themeService = {
      getRealmThemeName: jest.fn().mockReturnValue('idenplane'),
      resolveColors: jest.fn().mockReturnValue({
        primaryColor: '#2563eb',
        backgroundColor: '#f0f2f5',
      }),
    };
    templateService = {
      resolve: jest
        .fn()
        .mockReturnValue(
          '/app/themes/idenplane/email/templates/verify-email.hbs',
        ),
    };
    messageService = {
      getMessages: jest.fn().mockReturnValue({
        verifyEmailSubject: 'Verify your email',
        greeting: 'Hello',
      }),
    };

    service = new ThemeEmailService(
      themeService as any,
      templateService as any,
      messageService as any,
    );

    jest.clearAllMocks();
    mockedReadFileSync.mockReturnValue('Hello {{username}}, visit {{url}}');
  });

  describe('renderEmail', () => {
    it('should render email template with merged data', () => {
      const result = service.renderEmail(mockRealm, 'verify-email', {
        username: 'testuser',
        url: 'https://example.com/verify',
      });

      expect(themeService.getRealmThemeName).toHaveBeenCalledWith(
        mockRealm,
        'email',
      );
      expect(templateService.resolve).toHaveBeenCalledWith(
        'idenplane',
        'email',
        'verify-email',
      );
      expect(messageService.getMessages).toHaveBeenCalledWith(
        'idenplane',
        'email',
        'en',
      );
      expect(result).toContain('testuser');
      expect(result).toContain('https://example.com/verify');
    });

    it('should include realm name in template data', () => {
      mockedReadFileSync.mockReturnValue(
        'Realm: {{realmName}}, Display: {{realmDisplayName}}',
      );

      // Clear template cache by creating new instance
      service = new ThemeEmailService(
        themeService as any,
        templateService as any,
        messageService as any,
      );

      const result = service.renderEmail(mockRealm, 'test', {});

      expect(result).toContain('test-realm');
      expect(result).toContain('Test Realm');
    });

    it('should cache compiled templates', () => {
      service.renderEmail(mockRealm, 'verify-email', { username: 'user1' });
      service.renderEmail(mockRealm, 'verify-email', { username: 'user2' });

      // readFileSync should only be called once for the same template path
      expect(mockedReadFileSync).toHaveBeenCalledTimes(1);
    });

    it('should use realm name as displayName fallback', () => {
      const realmNoDisplay = { ...mockRealm, displayName: null };
      mockedReadFileSync.mockReturnValue('{{realmDisplayName}}');

      service = new ThemeEmailService(
        themeService as any,
        templateService as any,
        messageService as any,
      );

      const result = service.renderEmail(realmNoDisplay, 'test', {});
      expect(result).toBe(
        '<div dir="ltr" lang="en" style="direction:ltr;text-align:left">test-realm</div>',
      );
    });
  });

  describe('renderEmailSource', () => {
    it("renders a realm's own template with the email data, messages and language", () => {
      const html = service.renderEmailSource(
        mockRealm,
        '<p>{{msg "greeting"}} {{email}}: <a href="{{link}}">{{realmDisplayName}}</a></p>',
        { link: 'https://idp.example/x?a=1&b=2', email: 'jane@example.com' },
        'ar',
      );
      expect(html).toBe(
        '<div dir="rtl" lang="ar" style="direction:rtl;text-align:right"><p>Hello jane@example.com: <a href="https://idp.example/x?a&#x3D;1&amp;b&#x3D;2">Test Realm</a></p></div>',
      );
      // Not read from a file.
      expect(mockedReadFileSync).not.toHaveBeenCalled();
    });

    it('escapes the data it is given', () => {
      const html = service.renderEmailSource(
        mockRealm,
        '<p>{{email}}</p>',
        { email: '<script>x</script>' },
        'en',
      );
      expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    });
  });

  describe('getSubject', () => {
    it('should return message value for the key', () => {
      const subject = service.getSubject(mockRealm, 'verifyEmailSubject');

      expect(subject).toBe('Verify your email');
    });

    it('should return key itself when message is not found', () => {
      const subject = service.getSubject(mockRealm, 'nonExistentKey');

      expect(subject).toBe('nonExistentKey');
    });
  });

  describe('languages', () => {
    const realm = {
      ...mockRealm,
      id: 'realm-1',
      defaultLocale: 'fr',
      supportedLocales: [],
    } as any;

    it("renders in the realm's default locale when no locale is given", () => {
      service.renderEmail(realm, 'verify-email', {});
      service.getSubject(realm, 'verifyEmailSubject');
      expect(messageService.getMessages).toHaveBeenCalledWith(
        'idenplane',
        'email',
        'fr',
      );
      expect(messageService.getMessages).not.toHaveBeenCalledWith(
        'idenplane',
        'email',
        'en',
      );
    });

    it('renders Arabic right to left with lang and dir', () => {
      mockedReadFileSync.mockReturnValue('<p>{{locale}} {{dir}}</p>');
      service = new ThemeEmailService(
        themeService as any,
        templateService as any,
        messageService as any,
      );
      const html = service.renderEmail(realm, 'verify-email', {}, 'ar');
      expect(messageService.getMessages).toHaveBeenCalledWith(
        'idenplane',
        'email',
        'ar',
      );
      expect(html).toBe(
        '<div dir="rtl" lang="ar" style="direction:rtl;text-align:right"><p>ar rtl</p></div>',
      );
    });

    it('fills subject arguments', () => {
      messageService.getMessages.mockReturnValue({ s: 'Join {0} as {1}' });
      expect(service.getSubject(realm, 's', 'en', ['Acme', 'admin'])).toBe(
        'Join Acme as admin',
      );
    });

    it("finds the recipient's saved locale by user id or email", async () => {
      const prisma = {
        user: {
          findUnique: jest.fn().mockResolvedValue({ locale: 'ar' }),
          findFirst: jest.fn().mockResolvedValue({ locale: 'de' }),
        },
      };
      const withDb = new ThemeEmailService(
        themeService as any,
        templateService as any,
        messageService as any,
        undefined,
        prisma as any,
      );
      expect(await withDb.localeFor(realm, { userId: 'u1' })).toBe('ar');
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'u1' },
        select: { locale: true },
      });
      expect(await withDb.localeFor(realm, { email: 'a@example.com' })).toBe(
        'de',
      );
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', email: 'a@example.com' },
        select: { locale: true },
      });
      // Known locale: no lookup. None saved, or unsupported: the realm default.
      expect(await withDb.localeFor(realm, { locale: 'ja' })).toBe('ja');
      expect(await withDb.localeFor(realm, { locale: null })).toBe('fr');
      expect(
        await withDb.localeFor(
          { ...realm, supportedLocales: ['fr'] },
          { locale: 'ar' },
        ),
      ).toBe('fr');
      expect(await withDb.localeFor(realm)).toBe('fr');
      prisma.user.findUnique.mockRejectedValue(new Error('db down'));
      expect(await withDb.localeFor(realm, { userId: 'u1' })).toBe('fr');
    });
  });

  describe('withLanguage', () => {
    it('wraps a fragment in an element with lang, dir and the direction style', () => {
      expect(withLanguage('<p>x</p>', 'ar', true)).toBe(
        '<div dir="rtl" lang="ar" style="direction:rtl;text-align:right"><p>x</p></div>',
      );
    });

    it('sets lang and dir on the <html> of a full document, without wrapping it', () => {
      const doc = '<!DOCTYPE html>\n<html>\n<body><p>x</p></body>\n</html>';
      expect(withLanguage(doc, 'ar', true)).toBe(
        '<!DOCTYPE html>\n<html lang="ar" dir="rtl">\n<body><p>x</p></body>\n</html>',
      );
    });

    it("keeps a document's own lang and dir", () => {
      const doc = '<html lang="fr" dir="ltr"><body>x</body></html>';
      expect(withLanguage(doc, 'ar', true)).toBe(doc);
      expect(
        withLanguage('<HTML Lang="fr"><body>x</body></HTML>', 'ar', true),
      ).toBe('<HTML dir="rtl" Lang="fr"><body>x</body></HTML>');
    });
  });
});
