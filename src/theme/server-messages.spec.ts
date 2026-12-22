import { MCP_DESCRIPTIONS, MCP_READ, MCP_WRITE } from '../mcp/mcp-config.js';
import { ThemeMessageService } from './theme-message.service.js';
import { themeHandlebars } from './theme-handlebars.js';
import { registerHandlebarsHelpers } from './handlebars-helpers.js';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SUPPORTED_LOCALES } from './i18n.service.js';
import {
  SERVER_MESSAGES,
  localizeServerText,
  localizeThemeData,
  resolveThemeMessage,
  serverText,
  themeMessage,
  type ServerMessageKey,
} from './server-messages.js';

const ROOT = process.cwd();
const THEMES = ['idenplane', 'midnight'];
const PAGE_TYPES = ['login', 'account'];

/** A bundle as ThemeMessageService reads it (`\uXXXX` and `\\` decoded). */
function bundle(
  theme: string,
  type: string,
  locale: string,
): Record<string, string> {
  const file = join(
    ROOT,
    'themes',
    theme,
    type,
    'messages',
    `messages_${locale}.properties`,
  );
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('!')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    out[t.slice(0, eq).trim()] = t
      .slice(eq + 1)
      .trim()
      .replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, esc: string) =>
        esc[0] === 'u' ? String.fromCharCode(parseInt(esc.slice(1), 16)) : esc,
      );
  }
  return out;
}

function filesUnder(dir: string, suffix: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path, suffix);
    return entry.name.endsWith(suffix) ? [path] : [];
  });
}

const placeholders = (text: string) =>
  (text.match(/\{\d+\}/g) ?? []).sort().join(',');

const KEYS = Object.keys(SERVER_MESSAGES) as ServerMessageKey[];

describe('server messages in the theme bundles', () => {
  it.each(
    THEMES.flatMap((theme) =>
      PAGE_TYPES.flatMap((type) =>
        SUPPORTED_LOCALES.map((locale) => [theme, type, locale]),
      ),
    ),
  )(
    '%s/%s/%s has every server message, with the same placeholders',
    (theme, type, locale) => {
      const messages = bundle(theme, type, locale);
      const missing = KEYS.filter((key) => !messages[key]);
      expect(missing).toEqual([]);
      for (const key of KEYS) {
        expect([key, placeholders(messages[key])]).toEqual([
          key,
          placeholders(SERVER_MESSAGES[key]),
        ]);
      }
    },
  );

  it.each(THEMES.flatMap((theme) => PAGE_TYPES.map((type) => [theme, type])))(
    'the English %s/%s bundle says exactly what the server says',
    (theme, type) => {
      const english = bundle(theme, type, 'en');
      for (const key of KEYS) {
        expect([key, english[key]]).toEqual([key, SERVER_MESSAGES[key]]);
      }
    },
  );

  it('is translated: no other language keeps the English text of a sentence', () => {
    for (const locale of SUPPORTED_LOCALES.filter((l) => l !== 'en')) {
      const messages = bundle('idenplane', 'login', locale);
      const untranslated = KEYS.filter(
        (key) =>
          SERVER_MESSAGES[key].split(' ').length > 2 &&
          messages[key] === SERVER_MESSAGES[key],
      );
      expect([locale, untranslated]).toEqual([locale, []]);
    }
  });

  it.each(THEMES.flatMap((theme) => PAGE_TYPES.map((type) => [theme, type])))(
    'positions the %s/%s language switcher at the logical end',
    (theme, type) => {
      const layout = readFileSync(
        join(ROOT, 'themes', theme, type, 'templates/layouts/main.hbs'),
        'utf8',
      );
      expect(layout).toMatch(
        /class="lang-switcher" style="[^"]*inset-inline-end:1rem/,
      );
      expect(layout).not.toMatch(/class="lang-switcher" style="[^"]*right:/);
    },
  );

  it.each(THEMES)(
    'localizes the risk-block and sign-out notices in the %s Arabic theme',
    (theme) => {
      const messages = bundle(theme, 'login', 'ar');
      expect(
        localizeServerText(serverText('msgRiskBlocked'), messages, 'ar'),
      ).toContain('نشاط مريب');
      expect(
        localizeServerText(serverText('msgSignedOut'), messages, 'ar'),
      ).toBe('تم تسجيل خروجك.');
    },
  );

  it('has one key per English text, so a text maps back to one message', () => {
    const texts = Object.values(SERVER_MESSAGES);
    expect(new Set(texts).size).toBe(texts.length);
  });
});

describe('message keys used by the templates', () => {
  it.each(THEMES)(
    'shows the real redirect host on %s consent, with English fallback',
    (theme) => {
      registerHandlebarsHelpers();
      const service = new ThemeMessageService({
        getInheritanceChain: () => [theme],
        getThemeRoot: () => join(ROOT, 'themes'),
      } as never);
      const render = themeHandlebars.compile(
        readFileSync(
          join(ROOT, 'themes', theme, 'login/templates/consent.hbs'),
          'utf8',
        ),
      );
      for (const locale of SUPPORTED_LOCALES) {
        const messages = service.getMessages(theme, 'login', locale);
        const html = render({
          _messages: messages,
          mcpRedirectHost: 'claude.ai',
          clientName: 'Unverified <name>',
          mcpScopes: ['mcpScopeRead', 'mcpScopeWrite'],
        });
        expect(html).toContain('claude.ai');
        expect(html).not.toContain('<name>');
        if (locale === 'ar') {
          expect(html).toContain('بصلاحياتك الإدارية');
          expect(html).toContain('عرض المستخدمين');
        } else {
          expect(html).toContain('send you back to claude.ai');
          expect(html).toContain('own admin permissions');
          expect(html).toContain(MCP_DESCRIPTIONS[MCP_READ]);
          expect(html).toContain(MCP_DESCRIPTIONS[MCP_WRITE]);
        }
        expect(render({ _messages: messages, mcpDenied: true })).not.toContain(
          '<form',
        );
        expect(
          render({ _messages: messages, scopes: ['Profile'] }),
        ).not.toContain('own admin permissions');
      }
    },
  );

  it.each(THEMES.flatMap((theme) => PAGE_TYPES.map((type) => [theme, type])))(
    'every key a %s/%s template uses is in all ten languages',
    (theme, type) => {
      const used = new Set<string>();
      for (const file of filesUnder(
        join(ROOT, 'themes', theme, type, 'templates'),
        '.hbs',
      )) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(
          /\{\{#?(?:msg|msgArgs)\s+"([^"]+)"/g,
        )) {
          used.add(match[1]);
        }
      }
      expect(used.size).toBeGreaterThan(0);
      for (const locale of SUPPORTED_LOCALES) {
        const messages = bundle(theme, type, locale);
        // Connector text ships in English and Arabic. Other locales use
        // ThemeMessageService's English fallback until translated.
        const fallback =
          type === 'login' && !['en', 'ar'].includes(locale)
            ? ['mcpAppName', 'mcpRedirect', 'mcpPermissions', 'mcpDenied']
            : [];
        const missing = [...used].filter(
          (key) => !(key in messages) && !fallback.includes(key),
        );
        expect([locale, missing]).toEqual([locale, []]);
      }
    },
  );
});

describe('server text in source code', () => {
  const sources = filesUnder(join(ROOT, 'src'), '.ts').filter(
    (file) => !file.endsWith('.spec.ts'),
  );

  it('sets no page or error title from an English literal', () => {
    const offenders: string[] = [];
    for (const file of sources) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/\b(pageTitle|errorTitle|errorMessage)\s*:\s*['"`]/.test(line)) {
            offenders.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it('sends no English literal to a hosted page in a redirect', () => {
    const offenders: string[] = [];
    for (const file of sources) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (
            /(error|info|success)=\$\{encodeURIComponent\(\s*['"`][A-Z]/.test(
              line,
            )
          ) {
            offenders.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it('uses only keys that exist (checked by the compiler) and the English text unchanged', () => {
    expect(serverText('msgPasswordResetSent')).toBe(
      'If an account with that email exists, we sent a password reset link.',
    );
    expect(serverText('msgCodeSentTo', '+20******78')).toBe(
      'We sent a code to +20******78.',
    );
  });
});

describe('localizeServerText', () => {
  const ar = bundle('idenplane', 'login', 'ar');
  const ja = bundle('idenplane', 'login', 'ja');
  const en = bundle('idenplane', 'login', 'en');

  it('translates a known text into the page language', () => {
    expect(
      localizeServerText(serverText('msgPasswordResetSent'), ar, 'ar'),
    ).toBe(ar['msgPasswordResetSent']);
    expect(ar['msgPasswordResetSent']).not.toBe(
      SERVER_MESSAGES.msgPasswordResetSent,
    );
  });

  it.each([
    'Client not found',
    'Invalid redirect_uri',
    'client_id and redirect_uri are required',
  ])('localizes an untrusted authorization callback error %s', (error) => {
    expect(localizeServerText(error, ar, 'ar')).toBe(
      ar['msgRequestNotProcessed'],
    );
  });

  it.each([
    'msgLogoutReturnFailed',
    'Invalid logout request',
    'id_token_hint is required when post_logout_redirect_uri is specified',
    'id_token_hint or client_id is required when post_logout_redirect_uri is specified',
    'post_logout_redirect_uri is not valid for this client',
  ])('localizes the current or legacy logout error %s', (error) => {
    expect(localizeServerText(error, ar, 'ar')).toBe(
      ar['msgLogoutReturnFailed'],
    );
    expect(localizeServerText(error, en, 'en')).toBe(
      'Could not return to the application after signing out.',
    );
  });

  it('keeps the arguments of a message', () => {
    const text = serverText('msgCodeSentTo', '+20******78');
    expect(localizeServerText(text, ar, 'ar')).toBe(
      ar['msgCodeSentTo'].replace('{0}', '+20******78'),
    );
    expect(
      localizeServerText(serverText('msgFieldRequired', 'Team'), ja, 'ja'),
    ).toBe('「Team」を入力してください。');
  });

  it('translates the password policy errors joined into one text', () => {
    const joined = [
      serverText('msgPolicyMinLength', 12),
      serverText('msgPolicyDigit'),
    ].join('. ');
    expect(localizeServerText(joined, ja, 'ja')).toBe(
      `${ja['msgPolicyMinLength'].replace('{0}', '12')}。${ja['msgPolicyDigit']}`,
    );
    expect(localizeServerText(joined, ar, 'ar')).toBe(
      `${ar['msgPolicyMinLength'].replace('{0}', '12')}. ${ar['msgPolicyDigit']}`,
    );
  });

  it('leaves text it does not know unchanged', () => {
    expect(localizeServerText('redirect_uri is not registered', ar, 'ar')).toBe(
      'redirect_uri is not registered',
    );
    expect(
      localizeServerText(
        `${serverText('msgPasswordRequired')} Something else.`,
        ar,
        'ar',
      ),
    ).toBe(`${serverText('msgPasswordRequired')} Something else.`);
  });

  it('changes nothing in English', () => {
    for (const key of KEYS) {
      const english = serverText(key, 'X', 'Y');
      expect(localizeServerText(english, en, 'en')).toBe(english);
    }
  });

  it('falls back to English for a theme without the key', () => {
    expect(
      localizeServerText(serverText('msgPasswordRequired'), {}, 'ar'),
    ).toBe('Password is required.');
  });
});

describe('localizeThemeData', () => {
  const ar = bundle('idenplane', 'login', 'ar');

  it('translates the display fields and theme messages, and nothing else', () => {
    const data: Record<string, unknown> = {
      pageTitle: serverText('pageTitleForgotPassword'),
      info: serverText('msgPasswordResetSent'),
      error: 'custom text',
      username: serverText('pageTitleSignIn'),
      policyHints: [serverText('policyHintDigit')],
      scopes: [serverText('scopeEmail'), 'orders:read'],
      passwordHint: themeMessage('registerHintMustContain', [
        themeMessage('registerHintMinLength', 10),
        themeMessage('registerHintDigit'),
      ]),
      success: false,
      recoveryCodes: ['AAAA-BBBB'],
    };
    localizeThemeData(data, ar, 'ar');
    expect(data).toEqual({
      pageTitle: ar['pageTitleForgotPassword'],
      info: ar['msgPasswordResetSent'],
      error: 'custom text',
      username: 'Sign In',
      policyHints: [ar['policyHintDigit']],
      scopes: [ar['scopeEmail'], 'orders:read'],
      passwordHint: ar['registerHintMustContain'].replace(
        '{0}',
        `${ar['registerHintMinLength'].replace('{0}', '10')}، ${ar['registerHintDigit']}`,
      ),
      success: false,
      recoveryCodes: ['AAAA-BBBB'],
    });
  });

  it('builds the registration hint exactly as before in English', () => {
    const hint = themeMessage('registerHintMustContain', [
      themeMessage('registerHintMinLength', 8),
      themeMessage('registerHintUppercase'),
      themeMessage('registerHintDigit'),
    ]);
    expect(
      resolveThemeMessage(hint, bundle('idenplane', 'login', 'en'), 'en'),
    ).toBe('Must contain at least 8 characters, an uppercase letter, a digit');
  });
});
