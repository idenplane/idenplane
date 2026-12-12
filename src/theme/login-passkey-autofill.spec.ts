import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { registerHandlebarsHelpers } from './handlebars-helpers.js';
import {
  createThemeViewEngine,
  type ThemeViewEngine,
} from './theme-view-engine.js';

/**
 * Passkey autofill (WebAuthn conditional mediation) on the login page of
 * both built-in themes: the username field asks for passkeys in its
 * autofill list, and a nonce'd script starts the conditional request, only
 * when passkeys are on for the realm.
 */
describe('login page passkey autofill', () => {
  const NONCE = 'test-nonce';
  let engine: ThemeViewEngine;

  beforeAll(() => {
    registerHandlebarsHelpers();
    engine = createThemeViewEngine(join(process.cwd(), 'themes'), {
      cache: false,
    });
  });

  const render = (theme: string, locals: Record<string, unknown>) =>
    new Promise<string>((resolve, reject) =>
      engine(
        `${theme}/login/templates/login.hbs`,
        {
          realmName: 'acme',
          scriptNonce: NONCE,
          csrfToken: 'csrf',
          client_id: 'web',
          ...locals,
        },
        (error, html) => (error ? reject(error) : resolve(html!)),
      ),
    );

  const usernameAutocomplete = (html: string) =>
    /<input[^>]*id="username"[^>]*autocomplete="([^"]*)"/.exec(html)?.[1];

  const autofillScript = (html: string) =>
    /<script nonce="([^"]*)" data-passkey-autofill>([\s\S]*?)<\/script>/.exec(
      html,
    );

  describe.each(['idenplane', 'midnight'])('%s theme', (theme) => {
    it('with passkeys on, marks the username field for passkey autofill and starts a conditional request', async () => {
      const html = await render(theme, { webAuthnEnabled: true });

      expect(usernameAutocomplete(html)).toBe('username webauthn');
      const script = autofillScript(html);
      expect(script).not.toBeNull();
      // The page's CSP admits only scripts that carry its nonce.
      expect(script![1]).toBe(NONCE);
      const code = script![2];
      expect(code).toContain(
        'PublicKeyCredential.isConditionalMediationAvailable()',
      );
      expect(code).toContain("mediation: 'conditional'");
      expect(code).toContain('signal: controller.signal');
      // A usernameless request: no username is sent for the options.
      expect(code).toContain("var realmName = 'acme';");
      expect(code).toContain("'/webauthn/authenticate/options'");
      expect(code).toContain('body: JSON.stringify({})');
      expect(code).toContain("'/webauthn/authenticate/verify'");
      // Submitting the password form aborts the pending request.
      expect(code).toContain("addEventListener('submit', abortConditional)");
      // The rendered script is valid JavaScript.
      expect(() => new Script(code)).not.toThrow();
    });

    it('with passkeys off, renders a plain username field and no passkey script', async () => {
      const html = await render(theme, { webAuthnEnabled: false });

      expect(usernameAutocomplete(html)).toBe('username');
      expect(autofillScript(html)).toBeNull();
      expect(html).not.toContain('navigator.credentials');
      expect(html).not.toContain('webauthn/authenticate');
    });

    it('every inline script carries the page nonce', async () => {
      const html = await render(theme, { webAuthnEnabled: true });
      const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
      expect(scripts.length).toBeGreaterThan(0);
      for (const tag of scripts) {
        expect(tag).toContain(`nonce="${NONCE}"`);
      }
    });
  });

  const passkeyButton = (html: string) =>
    /<button[^>]*id="passkey-login-btn"[^>]*>([\s\S]*?)<\/button>/.exec(html);

  describe.each(['idenplane', 'midnight'])(
    '%s theme: passkey button',
    (theme) => {
      it('with passkeys on, shows a "Sign in with a passkey" button', async () => {
        const html = await render(theme, {
          webAuthnEnabled: true,
          _messages: {
            loginWithPasskey: 'Sign in with a passkey',
            loginPasskeyWaiting: 'Waiting for your device...',
          },
        });
        const button = passkeyButton(html);
        expect(button).not.toBeNull();
        expect(button![0]).toContain('type="button"');
        expect(button![1]).toContain('Sign in with a passkey');
      });

      it('with passkeys off, shows no passkey button', async () => {
        const html = await render(theme, { webAuthnEnabled: false });
        expect(passkeyButton(html)).toBeNull();
      });

      it('the button aborts the pending conditional request first, then asks with a modal request', async () => {
        const html = await render(theme, { webAuthnEnabled: true });
        const code = autofillScript(html)![2];
        expect(code).toContain("getElementById('passkey-login-btn')");
        const button = code.slice(
          code.indexOf('async function passkeyLogin()'),
        );
        expect(button.indexOf('abortConditional();')).toBeGreaterThan(-1);
        expect(button.indexOf('abortConditional();')).toBeLessThan(
          button.indexOf('navigator.credentials.get('),
        );
        // It waits for a conditional request's options first, so their
        // challenge cookie cannot replace the button's.
        expect(
          button.indexOf('await settleConditionalOptions();'),
        ).toBeLessThan(button.indexOf('fetchPasskeyOptions()'));
        // The modal request is not a conditional one.
        expect(button).toContain(
          'navigator.credentials.get({ publicKey: options })',
        );
        // It signs in through the same endpoint as autofill.
        expect(button).toContain('await finishPasskeyLogin(assertion);');
      });

      it('a passkey step without the password form shows the button and no username field', async () => {
        const html = await render(theme, {
          webAuthnEnabled: true,
          passwordFormHidden: true,
          passkeyOnly: true,
        });
        expect(html).not.toContain('id="username"');
        expect(passkeyButton(html)).not.toBeNull();
        const code = autofillScript(html)![2];
        // Autofill needs the username field: without it only the button works.
        expect(code).toContain(
          'if (!document.querySelector(\'input[autocomplete~="webauthn"]\')) return;',
        );
        expect(() => new Script(code)).not.toThrow();
      });
    },
  );

  it.each(['idenplane', 'midnight'])(
    '%s uses theme messages for the dividers, provider and passkey prompts',
    async (theme) => {
      const html = await render(theme, {
        webAuthnEnabled: true,
        identityProviders: [
          { displayName: 'A $& B', loginUrl: '/realms/acme/broker/example' },
        ],
        _messages: {
          loginOr: 'أو',
          loginWithPasskey: 'تسجيل الدخول باستخدام مفتاح مرور',
          loginPasskeyWaiting: 'في انتظار جهازك...',
          loginWithProvider: 'تسجيل الدخول باستخدام {0}',
        },
      });
      const button = passkeyButton(html)!;
      expect(html.match(/<span[^>]*>أو<\/span>/g)).toHaveLength(2);
      expect(html).toContain('تسجيل الدخول باستخدام A $&amp; B');
      expect(button[0]).toContain('data-waiting="في انتظار جهازك..."');
      expect(button[1]).toContain('تسجيل الدخول باستخدام مفتاح مرور');
      const code = autofillScript(html)![2];
      expect(code).toContain("getAttribute('data-waiting')");
      expect(code).toContain("getAttribute('data-label')");
    },
  );

  it.each(['ar', 'de', 'en', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'zh'])(
    'midnight: messages_%s translates the passkey button and divider',
    (locale) => {
      const file = readFileSync(
        join(
          process.cwd(),
          'themes/midnight/login/messages',
          `messages_${locale}.properties`,
        ),
        'utf-8',
      );
      const keys = ['loginWithPasskey', 'loginPasskeyWaiting', 'loginOr'];
      for (const key of keys) {
        const line = file.split('\n').find((l) => l.startsWith(`${key}=`));
        expect(line).toBeDefined();
        expect(line!.slice(key.length + 1).trim()).not.toBe('');
      }
      if (locale !== 'en') {
        // A translation, not the English text.
        expect(file).not.toContain('loginWithPasskey=Sign in with a passkey');
        expect(file).not.toContain('loginOr=or\n');
      }
    },
  );
});
