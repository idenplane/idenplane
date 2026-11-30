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

  it('idenplane: the passkey button aborts the pending conditional request first', async () => {
    const html = await render('idenplane', { webAuthnEnabled: true });
    const code = autofillScript(html)![2];
    const button = code.slice(code.indexOf('async function passkeyLogin()'));
    expect(button.indexOf('abortConditional();')).toBeGreaterThan(-1);
    expect(button.indexOf('abortConditional();')).toBeLessThan(
      button.indexOf('navigator.credentials.get('),
    );
    // The modal request is not a conditional one.
    expect(button).toContain(
      'navigator.credentials.get({ publicKey: options })',
    );
  });

  it('midnight: no autofill script on a step without the password form', async () => {
    const html = await render('midnight', {
      webAuthnEnabled: true,
      passwordFormHidden: true,
      passkeyOnly: true,
    });
    expect(html).not.toContain('id="username"');
    expect(autofillScript(html)).toBeNull();
  });
});
