import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginRegistry } from '../plugins/plugin-registry.js';
import type { ThemePlugin } from '../plugins/plugin.interface.js';
import { PluginThemeService } from './plugin-theme.service.js';
import { pluginThemesRoot } from './plugin-themes-dir.js';
import { ThemeMessageService } from './theme-message.service.js';
import { ThemeService } from './theme.service.js';
import { ThemeTemplateService } from './theme-template.service.js';

const teal = (over: Partial<ThemePlugin> = {}): ThemePlugin => ({
  name: 'teal-plugin',
  version: '1.0.0',
  type: 'theme',
  themeName: 'teal',
  getTheme: () => ({
    displayName: 'Teal',
    colors: { primaryColor: '#0f766e' },
    css: { login: ['css/teal.css'] },
    files: {
      'login/templates/login.hbs':
        '{{#unless passwordFormHidden}}<form></form>{{/unless}}',
      'login/messages/messages_en.properties': 'loginSignIn=Go teal\n',
      'login/resources/css/teal.css': '.auth-card{}',
    },
  }),
  ...over,
});

describe('PluginThemeService', () => {
  let themes: ThemeService;
  let templates: ThemeTemplateService;
  let messages: ThemeMessageService;
  let registry: PluginRegistry;
  let service: PluginThemeService;

  beforeEach(async () => {
    // The real themes directory of the repository (idenplane, midnight).
    themes = new ThemeService(undefined as never);
    await themes.onModuleInit();
    templates = new ThemeTemplateService(themes);
    messages = new ThemeMessageService(themes);
    registry = new PluginRegistry();
    service = new PluginThemeService(themes, messages, registry);
  });

  it('makes an enabled theme plugin a theme realms can select, resolved like a built-in one', async () => {
    registry.register(teal(), true);
    await service.onApplicationBootstrap();

    expect(themes.getAvailableThemes().map((t) => t.name)).toContain('teal');
    expect(
      themes.getRealmThemeName({ loginTheme: 'teal' } as never, 'login'),
    ).toBe('teal');
    // Its own template, written under this process's plugin-themes directory.
    const login = templates.resolve('teal', 'login', 'login');
    expect(login).toBe(
      join(pluginThemesRoot(), 'teal', 'login', 'templates', 'login.hbs'),
    );
    expect(readFileSync(login, 'utf8')).toContain('passwordFormHidden');
    // Inherited from its parent (idenplane by default).
    expect(templates.resolve('teal', 'login', 'totp')).toBe(
      join(
        process.cwd(),
        'themes',
        'idenplane',
        'login',
        'templates',
        'totp.hbs',
      ),
    );
    // Its messages over the parent's.
    const en = messages.getMessages('teal', 'login', 'en');
    expect(en['loginSignIn']).toBe('Go teal');
    expect(en['loginPassword']).toBe('Password');
    expect(themes.resolveCss('teal', 'login')).toContain(
      '/themes/teal/login/resources/css/teal.css',
    );
    expect(themes.resolveColors('teal', {} as never).primaryColor).toBe(
      '#0f766e',
    );
  });

  it('loads nothing from a disabled plugin, and removes the theme when it is disabled', async () => {
    registry.register(teal(), false);
    await service.onApplicationBootstrap();
    expect(themes.getTheme('teal')).toBeUndefined();

    registry.setEnabled('teal-plugin', true);
    await service.sync();
    expect(themes.getTheme('teal')).toBeDefined();

    registry.setEnabled('teal-plugin', false);
    await service.sync();
    expect(themes.getTheme('teal')).toBeUndefined();
    expect(existsSync(join(pluginThemesRoot(), 'teal'))).toBe(false);
    // A realm that selected it gets the default theme.
    expect(
      themes.getRealmThemeName({ loginTheme: 'teal' } as never, 'login'),
    ).toBe('idenplane');
  });

  it('never replaces a built-in theme or another plugin theme', async () => {
    registry.register(teal({ name: 'evil', themeName: 'idenplane' }), true);
    registry.register(teal(), true);
    registry.register(teal({ name: 'copycat' }), true);
    await service.onApplicationBootstrap();
    expect(themes.isPluginTheme('idenplane')).toBe(false);
    expect([...service.activeThemes()]).toEqual([['teal-plugin', 'teal']]);
  });

  it('does not load a theme that fails the checks, a getTheme() that throws, or one whose parent is missing', async () => {
    registry.register(
      teal({
        name: 'bad-files',
        themeName: 'bad-files',
        getTheme: () => ({ files: { 'login/resources/x.js': 'alert(1)' } }),
      }),
      true,
    );
    registry.register(
      teal({
        name: 'throws',
        themeName: 'throws',
        getTheme: () => {
          throw new Error('boom');
        },
      }),
      true,
    );
    registry.register(
      teal({
        name: 'orphan',
        themeName: 'orphan',
        getTheme: () => ({ parent: 'nowhere', files: {} }),
      }),
      true,
    );
    await service.onApplicationBootstrap();
    for (const name of ['bad-files', 'throws', 'orphan']) {
      expect(themes.getTheme(name)).toBeUndefined();
    }
  });

  it('does nothing without the plugin system', async () => {
    const alone = new PluginThemeService(themes, messages);
    await expect(alone.onApplicationBootstrap()).resolves.toBeUndefined();
    await expect(alone.sync()).resolves.toBeUndefined();
  });
});
