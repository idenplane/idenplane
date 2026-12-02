import { readFileSync } from 'fs';
import { join } from 'path';
import type { Realm } from '@prisma/client';
import { ThemeService } from './theme.service.js';
import { ThemeTemplateService } from './theme-template.service.js';
import { ThemeMessageService } from './theme-message.service.js';
import { ThemeEmailService } from './theme-email.service.js';
import { SUPPORTED_LOCALES } from './i18n.service.js';

/**
 * The bundled email themes, rendered from the files on disk: every email in
 * every bundled language, with no message key left untranslated.
 */
describe('bundled email templates', () => {
  let email: ThemeEmailService;
  let messages: ThemeMessageService;

  const realm = (emailTheme: string) =>
    ({
      name: 'acme',
      displayName: 'Acme <Corp>',
      emailTheme,
      themeName: null,
      theme: {},
      defaultLocale: 'en',
      supportedLocales: [],
    }) as unknown as Realm;

  const SECURITY_EMAILS: Array<[string, Record<string, unknown>]> = [
    ['account-locked', { username: 'jdoe', permanent: false }],
    ['account-locked', { username: 'jdoe', permanent: true }],
    [
      'password-changed',
      {
        username: 'jdoe',
        time: 'Tue, 01 Dec 2026 10:00:00 GMT',
        ipAddress: '203.0.113.7',
        device: 'Firefox',
      },
    ],
    [
      'suspicious-login',
      {
        time: 'Tue, 01 Dec 2026 10:00:00 GMT',
        ipAddress: '203.0.113.7',
        location: '',
        device: '',
      },
    ],
    [
      'email-change',
      {
        username: 'jdoe',
        confirmUrl: 'https://id.example.com/confirm',
        minutes: 30,
      },
    ],
    ['email-changed', { username: 'jdoe', newEmail: 'new@example.com' }],
    [
      'session-terminated',
      {
        username: 'jdoe',
        time: 'Tue, 01 Dec 2026 10:00:00 GMT',
        reason: 'Stolen laptop',
      },
    ],
  ];

  const SECURITY_KEYS = [
    'accountLockedTemporarySubject',
    'accountLockedPermanentSubject',
    'passwordChangedSubject',
    'suspiciousLoginSubject',
    'emailChangeSubject',
    'emailChangedSubject',
    'sessionTerminatedSubject',
    'sessionTerminatedReasonCriticalRisk',
    'sessionTerminatedReasonRiskThreshold',
  ];

  beforeAll(async () => {
    const themes = new ThemeService(undefined as never);
    await themes.onModuleInit();
    messages = new ThemeMessageService(themes);
    email = new ThemeEmailService(
      themes,
      new ThemeTemplateService(themes),
      messages,
    );
  });

  describe.each(['idenplane', 'midnight'])('%s theme', (theme) => {
    it.each([...SUPPORTED_LOCALES])(
      'renders every security email in %s',
      (locale) => {
        const english = messages.getMessages(theme, 'email', 'en');
        // Read the bundle itself: getMessages fills gaps with English.
        const own = readFileSync(
          join(
            process.cwd(),
            'themes',
            theme,
            'email',
            'messages',
            `messages_${locale}.properties`,
          ),
          'utf-8',
        );
        for (const key of Object.keys(english)) {
          expect(own).toMatch(new RegExp(`^${key}=`, 'm'));
        }
        for (const [template, data] of SECURITY_EMAILS) {
          const html = email.renderEmail(realm(theme), template, data, locale);
          expect(html).toContain(`lang="${locale}"`);
          // No raw message key (camelCase identifier) made it into the text.
          expect(html).not.toMatch(
            /\b(accountLocked|passwordChanged|suspiciousLogin|emailDetail|emailChange|emailChanged|sessionTerminated)[A-Z]\w*/,
          );
          expect(html).not.toContain('{0}');
        }
        for (const key of SECURITY_KEYS) {
          expect(email.getSubject(realm(theme), key, locale)).not.toBe(key);
        }
      },
    );
  });

  it('renders Arabic right to left, and escapes the values it is given', () => {
    const html = email.renderEmail(
      realm('idenplane'),
      'password-changed',
      {
        username: '<img src=x onerror=alert(1)>',
        time: 'now',
        ipAddress: '203.0.113.7',
        device: '<script>x</script>',
      },
      'ar',
    );
    expect(html.startsWith('<div dir="rtl" lang="ar"')).toBe(true);
    expect(html).toContain('direction:rtl');
    expect(html).toContain('تم تغيير كلمة المرور');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;img src&#x3D;x onerror&#x3D;alert(1)&gt;');
  });

  it('names the account and realm in the lockout email, escaped', () => {
    const html = email.renderEmail(
      realm('idenplane'),
      'account-locked',
      { username: 'a"<b>', permanent: true },
      'en',
    );
    expect(html).toContain('Account Permanently Locked');
    expect(html).toContain('a&quot;&lt;b&gt;');
    expect(html).toContain('Acme &lt;Corp&gt;');
  });

  it('says "Unknown" for missing request details', () => {
    const html = email.renderEmail(
      realm('idenplane'),
      'suspicious-login',
      { time: 'now', ipAddress: '', location: '', device: '' },
      'fr',
    );
    expect(html).toContain('Lieu inconnu');
    expect(html).toContain('Inconnu');
  });
});
