import {
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { PluginRegistry } from '../plugins/plugin-registry.js';
import type { ThemePlugin } from '../plugins/plugin.interface.js';
import { ThemeService } from './theme.service.js';
import { ThemeMessageService } from './theme-message.service.js';
import { checkPluginThemeBundle } from './plugin-theme-bundle.js';
import { pluginThemesRoot } from './plugin-themes-dir.js';
import type { ThemeColors, ThemeDefinition } from './theme.types.js';

/** How long a theme plugin's getTheme() may take; then it is not loaded. */
export const PLUGIN_THEME_TIMEOUT_MS = 10_000;

/**
 * Makes the themes of enabled theme plugins available to realms.
 *
 * When a theme plugin is enabled (at start, by an admin, or on another
 * instance through the cache bus), its `getTheme()` result is checked like
 * an uploaded theme (checkPluginThemeBundle), written to this process's
 * plugin-themes directory in the layout of a theme directory, and
 * registered with ThemeService. From there it is resolved exactly like a
 * built-in theme: the same template lookup and inheritance, the same view
 * engine (whose runtime options are the template sandbox), the same
 * message bundles and the same `/themes` static route. When the plugin is
 * disabled or uninstalled the theme is removed, and realms using it get
 * `idenplane`. A plugin whose theme is refused, throws or times out is not
 * loaded (logged); nothing else changes.
 */
@Injectable()
export class PluginThemeService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PluginThemeService.name);
  /** Plugin name → the theme it provides, while registered. */
  private readonly active = new Map<string, string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly themes: ThemeService,
    private readonly messages: ThemeMessageService,
    @Optional() private readonly registry?: PluginRegistry,
  ) {}

  /** After every module's init: the themes and the plugins are loaded. */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.registry) return;
    this.registry.onChange(() => {
      void this.sync().catch((err: unknown) =>
        this.logger.warn(
          `Could not apply a theme plugin change: ${String(err)}`,
        ),
      );
    });
    await this.sync();
  }

  /** The themes plugins provide now (plugin name → theme name). */
  activeThemes(): ReadonlyMap<string, string> {
    return this.active;
  }

  /**
   * Brings the plugin themes in line with the enabled theme plugins. Runs
   * one at a time, in order.
   */
  sync(): Promise<void> {
    const run = this.queue.then(() => this.syncNow());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async syncNow(): Promise<void> {
    if (!this.registry) return;
    const enabled = new Map(
      this.registry
        .getEnabledByType<ThemePlugin>('theme')
        .map((plugin) => [plugin.name, plugin]),
    );
    let changed = false;

    for (const [pluginName, themeName] of [...this.active]) {
      if (enabled.has(pluginName)) continue;
      this.active.delete(pluginName);
      await this.themes.unregisterPluginTheme(themeName);
      await rm(join(pluginThemesRoot(), themeName), {
        recursive: true,
        force: true,
      });
      changed = true;
    }

    for (const [pluginName, plugin] of enabled) {
      if (this.active.has(pluginName)) continue;
      try {
        const themeName = await this.install(plugin);
        this.active.set(pluginName, themeName);
        changed = true;
      } catch (err) {
        this.logger.error(
          `Theme plugin '${pluginName}' was not loaded: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (changed) this.messages.clearCache();
  }

  private async install(plugin: ThemePlugin): Promise<string> {
    const themeName: unknown = plugin.themeName;
    if (typeof themeName === 'string') {
      if (
        this.themes.getTheme(themeName) &&
        !this.themes.isPluginTheme(themeName)
      ) {
        throw new Error(
          `a theme named "${themeName}" already exists and cannot be replaced`,
        );
      }
      if ([...this.active.values()].includes(themeName)) {
        throw new Error(
          `another plugin already provides the theme "${themeName}"`,
        );
      }
    }

    const bundle = await this.withTimeout(plugin);
    const checked = checkPluginThemeBundle(themeName, bundle);
    if (checked.parent !== null && !this.themes.getTheme(checked.parent)) {
      throw new Error(
        `theme "${checked.name}" extends "${checked.parent}", which is not loaded`,
      );
    }

    // Written from scratch, under this process's directory only.
    const root = pluginThemesRoot();
    const dir = join(root, checked.name);
    await rm(dir, { recursive: true, force: true });
    for (const [path, bytes] of checked.files) {
      const target = resolve(dir, path);
      const rel = relative(dir, target);
      if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
        throw new Error(`${path}: not a path inside the theme`);
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { mode: 0o644 });
    }

    const definition: ThemeDefinition = {
      name: checked.name,
      displayName: checked.displayName,
      description: checked.description,
      parent: checked.parent,
      // A theme sets only the colours it changes (resolveColors).
      colors: checked.colors as unknown as ThemeColors,
      types: checked.types,
    };
    await this.themes.registerPluginTheme(definition, root);
    return checked.name;
  }

  private async withTimeout(plugin: ThemePlugin): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `getTheme() did not answer within ${PLUGIN_THEME_TIMEOUT_MS} ms`,
            ),
          ),
        PLUGIN_THEME_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([
        Promise.resolve().then(() => plugin.getTheme()),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
