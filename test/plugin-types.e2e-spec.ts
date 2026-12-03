import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  ACR,
  PASSWORD,
  TXN_COOKIE,
  authorizeUrl,
  bindRealm,
  codeFrom,
  createFlow,
  createUser,
  idTokenClaims,
  type Steps,
  withRuntimeEnv,
} from './helpers/auth-flow';
import { PluginRegistry } from '../src/plugins/plugin-registry.js';
import { PluginThemeService } from '../src/theme/plugin-theme.service.js';
import type {
  AuthProviderPlugin,
  ThemePlugin,
} from '../src/plugins/plugin.interface.js';

/**
 * The auth-provider and theme plugin types: a flow step backed by an
 * enabled auth-provider plugin (and failing closed once it is disabled),
 * and a theme plugin's theme selected by a realm. Plugins are registered
 * in the running app's registry, as the loader would, with their
 * installed_plugins rows.
 */
describe('Plugin types: auth-provider steps and theme plugins (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let restoreEnv: () => void;
  let registry: PluginRegistry;
  const REALM = 'e2e-plugin-types';
  const AUTH_PLUGIN = 'e2e-site-code';
  const THEME_PLUGIN = 'e2e-theme-plugin';
  const authenticate = jest.fn();

  const authProvider: AuthProviderPlugin = {
    name: AUTH_PLUGIN,
    version: '1.0.0',
    type: 'auth-provider',
    displayName: 'Site code',
    fields: [{ name: 'code', label: 'Site code', type: 'password' }],
    authenticate: (...args) => authenticate(...args),
  };
  const themePlugin: ThemePlugin = {
    name: THEME_PLUGIN,
    version: '1.0.0',
    type: 'theme',
    themeName: 'e2e-teal',
    getTheme: () => ({
      displayName: 'E2E Teal',
      css: { login: ['css/teal.css'] },
      files: {
        'login/resources/css/teal.css': '.e2e-teal{}',
        'login/messages/messages_en.properties': 'loginSignIn=Teal sign in\n',
      },
    }),
  };

  const setEnabled = async (name: string, enabled: boolean) => {
    await ctx.prisma.installedPlugin.update({
      where: { name },
      data: { enabled },
    });
    registry.setEnabled(name, enabled);
    await app.get(PluginThemeService).sync();
  };

  beforeAll(async () => {
    restoreEnv = withRuntimeEnv('true');
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adaptiveAuthEnabled: false, passwordMaxAgeDays: 0 },
    });
    registry = app.get(PluginRegistry);
    for (const plugin of [authProvider, themePlugin]) {
      await ctx.prisma.installedPlugin.upsert({
        where: { name: plugin.name },
        create: {
          name: plugin.name,
          version: plugin.version,
          type: plugin.type,
          enabled: true,
        },
        update: { enabled: true },
      });
      registry.register(plugin, true);
    }
    await app.get(PluginThemeService).sync();
  }, 30_000);

  afterAll(async () => {
    await bindRealm(ctx.prisma, seeded.realm.id, null, false);
    for (const name of [AUTH_PLUGIN, THEME_PLUGIN]) {
      registry.unregister(name);
      await ctx.prisma.installedPlugin
        .delete({ where: { name } })
        .catch(() => {});
    }
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
    restoreEnv();
  });

  beforeEach(() => authenticate.mockReset());

  describe('auth-provider plugin as a flow step', () => {
    const PASSWORD_THEN_PLUGIN: Steps = [
      { id: 'pw', type: 'password', required: true, order: 1 },
      {
        id: 'site',
        type: 'plugin',
        required: true,
        order: 2,
        config: { plugin: AUTH_PLUGIN },
      },
    ];

    const toPluginStep = async (browser: Browser, username: string) => {
      const auth = await browser.get(authorizeUrl(REALM));
      expect(auth.status).toBe(302);
      const login = await browser.get(`/realms/${REALM}/login`);
      const pw = await browser.post(`/realms/${REALM}/login`, {
        username,
        password: PASSWORD,
        _csrf: csrfFrom(login.text),
      });
      expect(pw.headers['location']).toBe(`/realms/${REALM}/login`);
      const page = await browser.get(`/realms/${REALM}/login`);
      expect(page.status).toBe(200);
      expect(page.text).toContain(`action="/realms/${REALM}/login/plugin"`);
      expect(page.text).toContain('name="fields[code]"');
      expect(page.text).toContain('Site code');
      return csrfFrom(page.text);
    };

    it('the flow API accepts the step only for an enabled auth-provider plugin', async () => {
      const create = (plugin: string) =>
        request(app.getHttpServer())
          .post(`/admin/realms/${REALM}/auth-flows`)
          .set('x-admin-api-key', TEST_ADMIN_API_KEY)
          .send({
            name: `plugin-${plugin}-${Date.now()}`,
            steps: [
              { id: 'pw', type: 'password', required: true, order: 1 },
              {
                id: 'p',
                type: 'plugin',
                required: true,
                order: 2,
                config: { plugin },
              },
            ],
          });
      expect((await create(AUTH_PLUGIN)).status).toBe(201);
      const refused = await create('not-installed');
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('plugin_not_found');
    });

    it('password, then the plugin: a refusal, then the code it accepts signs in', async () => {
      const flow = await createFlow(
        ctx.prisma,
        seeded.realm.id,
        'pw-plugin',
        PASSWORD_THEN_PLUGIN,
      );
      await bindRealm(ctx.prisma, seeded.realm.id, flow.id);
      const user = await createUser(
        ctx.prisma,
        seeded.realm.id,
        'plugin-user-1',
      );
      const browser = new Browser(app);
      const csrf = await toPluginStep(browser, user.username);

      authenticate.mockResolvedValueOnce({ success: false, error: 'wrong' });
      const wrong = await browser.post(`/realms/${REALM}/login/plugin`, {
        'fields[code]': 'nope',
        _csrf: csrf,
      });
      expect(wrong.status).toBe(302);
      expect(wrong.headers['location']).toMatch(/error=Invalid/);

      const again = await browser.get(`/realms/${REALM}/login`);
      authenticate.mockImplementationOnce(
        async (_fields, _realm, req: { user: { id: string } }) => ({
          success: true,
          userId: req.user.id,
        }),
      );
      const done = await browser.post(`/realms/${REALM}/login/plugin`, {
        'fields[code]': 'right',
        _csrf: csrfFrom(again.text),
      });
      expect(done.status).toBe(302);
      const [fields, realmName, req] = authenticate.mock.calls.at(-1) as [
        Record<string, string>,
        string,
        { user: { id: string }; realmName: string },
      ];
      expect({ ...fields }).toEqual({ code: 'right' });
      expect(realmName).toBe(REALM);
      expect(req.user.id).toBe(user.id);

      const claims = await idTokenClaims(
        app,
        REALM,
        codeFrom(done.headers['location'] as string),
      );
      expect(claims['sub']).toBe(user.id);
      expect(claims['acr']).toBe(ACR.password);
    });

    it('fails closed: a throwing plugin ends the login, a disabled one makes the binding 503', async () => {
      const flow = await createFlow(
        ctx.prisma,
        seeded.realm.id,
        'pw-plugin-closed',
        PASSWORD_THEN_PLUGIN,
      );
      await bindRealm(ctx.prisma, seeded.realm.id, flow.id);
      const user = await createUser(
        ctx.prisma,
        seeded.realm.id,
        'plugin-user-2',
      );
      const browser = new Browser(app);
      const csrf = await toPluginStep(browser, user.username);

      authenticate.mockRejectedValueOnce(new Error('token server down'));
      const thrown = await browser.post(`/realms/${REALM}/login/plugin`, {
        'fields[code]': 'x',
        _csrf: csrf,
      });
      expect(thrown.status).toBe(302);
      expect(thrown.headers['location']).not.toContain('code=');
      expect(browser.jar.has(TXN_COOKIE)).toBe(false);

      await setEnabled(AUTH_PLUGIN, false);
      try {
        const auth = await new Browser(app).get(authorizeUrl(REALM));
        expect(auth.status).toBe(503);
      } finally {
        await setEnabled(AUTH_PLUGIN, true);
      }
    });
  });

  describe('theme plugin', () => {
    it('a realm selects the plugin theme; disabling the plugin gives it the default theme', async () => {
      await bindRealm(ctx.prisma, seeded.realm.id, null, false);
      const themes = await request(app.getHttpServer())
        .get(`/admin/realms/${REALM}/themes/built-in`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY);
      expect(themes.status).toBe(200);
      expect(
        (themes.body as Array<{ name: string }>).map((t) => t.name),
      ).toContain('e2e-teal');

      const update = await request(app.getHttpServer())
        .put(`/admin/realms/${REALM}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ loginTheme: 'e2e-teal' });
      expect(update.status).toBe(200);

      const page = await new Browser(app).get(`/realms/${REALM}/login`);
      expect(page.status).toBe(200);
      expect(page.text).toContain(
        '/themes/e2e-teal/login/resources/css/teal.css',
      );
      expect(page.text).toContain('Teal sign in');

      await setEnabled(THEME_PLUGIN, false);
      try {
        const plain = await new Browser(app).get(`/realms/${REALM}/login`);
        expect(plain.status).toBe(200);
        expect(plain.text).not.toContain('e2e-teal');
        expect(plain.text).not.toContain('Teal sign in');
      } finally {
        await setEnabled(THEME_PLUGIN, true);
      }
    });
  });
});
