import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { PrismaService } from '../prisma/prisma.service.js';
import { PluginLoaderService } from './plugin-loader.service.js';
import { PluginRegistry } from './plugin-registry.js';
import { CacheBusService } from '../cache/cache-bus.service.js';

/** Bus topic: a plugin was enabled, disabled or uninstalled somewhere. */
const TOPIC = 'plugin-state';
import type {
  IdenplanePlugin,
  PluginContext,
  EventListenerPlugin,
  TokenEnrichmentPlugin,
} from './plugin.interface.js';
import {
  isEventListenerPlugin,
  isTokenEnrichmentPlugin,
} from './plugin.interface.js';

export interface PluginSummary {
  name: string;
  version: string;
  description?: string;
  type: string;
  enabled: boolean;
  config: Record<string, any> | null;
  installedAt: Date;
  updatedAt: Date;
}

/**
 * PluginManagerService manages the full plugin lifecycle:
 * discovery, loading, enabling, disabling, and uninstalling.
 *
 * All calls into plugin code are wrapped in try/catch for isolation.
 */
@Injectable()
export class PluginManagerService implements OnModuleInit {
  private readonly logger = new Logger(PluginManagerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly loader: PluginLoaderService,
    private readonly registry: PluginRegistry,
    private readonly bus: CacheBusService,
  ) {
    // An admin's enable, disable or uninstall reaches one instance; every
    // other one hears it here and follows, so a plugin disabled for a reason
    // stops everywhere, not only where the request landed. After a gap in
    // the channel, every state is reread from the database.
    bus.onMessage(TOPIC, (message) => {
      void this.followRemoteChange(message as { name: string }).catch(
        (err: unknown) =>
          this.logger.warn(`Could not apply a plugin change: ${String(err)}`),
      );
    });
    bus.onReset(() => {
      void this.resyncFromDatabase().catch((err: unknown) =>
        this.logger.warn(`Could not resync plugin states: ${String(err)}`),
      );
    });
  }

  /**
   * Brings this instance's registry in line with the database for one
   * plugin. A no-op where it already is, such as on the instance that made
   * the change. The plugin's own cleanup on uninstall (onUninstall) ran once,
   * there; here the plugin is only disabled and dropped.
   */
  private async followRemoteChange({ name }: { name: string }): Promise<void> {
    const entry = this.registry.get(name);
    if (!entry) return; // not loaded on this instance
    const record = await this.prisma.installedPlugin.findUnique({
      where: { name },
    });
    const enabled = record?.enabled ?? false;
    const config = (record?.config ?? null) as Record<string, any> | null;
    if (entry.enabled !== enabled) {
      this.registry.setEnabled(name, enabled);
      await this.invokeLifecycle(
        entry.plugin,
        enabled ? 'onEnable' : 'onDisable',
        this.buildContext(entry.plugin, config),
      );
      this.logger.log(
        `Plugin '${name}' ${enabled ? 'enabled' : 'disabled'} elsewhere; following.`,
      );
    }
    if (!record) this.registry.unregister(name);
  }

  private async resyncFromDatabase(): Promise<void> {
    for (const name of this.registry.getAll().map((e) => e.plugin.name)) {
      await this.followRemoteChange({ name });
    }
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  async onModuleInit(): Promise<void> {
    await this.loadAndSyncPlugins();
  }

  /**
   * Discover plugins from disk and npm, register them in the registry,
   * and sync enabled/disabled state from the database.
   */
  async loadAndSyncPlugins(): Promise<void> {
    this.logger.log('Starting plugin discovery...');

    const discovered = await this.loader.discoverAll();
    this.logger.log(`Discovered ${discovered.length} plugin(s).`);

    for (const { plugin, sourcePath } of discovered) {
      await this.installOrSync(plugin, sourcePath);
    }

    this.logger.log(
      `Plugin system initialised. ${this.registry.size} plugin(s) registered.`,
    );
  }

  /**
   * Compute a SHA-256 hex digest of a file on disk.
   * Returns null if the file cannot be read (e.g. bundled/virtual module).
   */
  private computeFileHash(filePath: string): string | null {
    try {
      const contents = readFileSync(filePath);
      return createHash('sha256').update(contents).digest('hex');
    } catch {
      return null;
    }
  }

  /**
   * Install a plugin if it is not already in the DB, or sync its state from DB.
   * @param sourcePath Absolute path to the plugin's resolved entry file — used
   *   for integrity verification.
   */
  /** Where each loaded plugin's file is, for approving it on enable. */
  private readonly sourcePaths = new Map<string, string>();

  private async installOrSync(
    plugin: IdenplanePlugin,
    sourcePath: string,
  ): Promise<void> {
    this.sourcePaths.set(plugin.name, sourcePath);
    try {
      const currentHash = this.computeFileHash(sourcePath);

      let record = await this.prisma.installedPlugin.findUnique({
        where: { name: plugin.name },
      });

      // First time seeing this plugin: persist it DISABLED, recording the
      // current file hash as the baseline an admin approves by enabling it
      // (a plugin runs in-process with the database client). Another
      // instance booting at the same moment may insert it first; then this
      // one takes that row and continues, rather than running without it.
      let installedHere = false;
      if (!record) {
        try {
          record = await this.prisma.installedPlugin.create({
            data: {
              name: plugin.name,
              version: plugin.version,
              type: plugin.type,
              enabled: false,
              config: Prisma.JsonNull,
              fileHash: currentHash,
            },
          });
          installedHere = true;
        } catch (err) {
          if ((err as { code?: string }).code !== 'P2002') throw err;
          record = await this.prisma.installedPlugin.findUniqueOrThrow({
            where: { name: plugin.name },
          });
        }
      }

      if (installedHere) {
        const context = this.buildContext(plugin, null);
        await this.invokeLifecycle(plugin, 'onInstall', context);
        this.logger.log(
          `Installed new plugin '${plugin.name}' (hash: ${currentHash ?? 'unavailable'}), disabled. ` +
            `Enable it with POST /admin/plugins/${plugin.name}/enable.`,
        );
      } else {
        // Already known — verify file integrity against the stored hash.
        if (record.fileHash && currentHash && record.fileHash !== currentHash) {
          // The file is not the one an admin enabled: it stays disabled
          // until an admin enables it again, which approves this file.
          this.logger.error(
            `Integrity check failed for plugin '${plugin.name}': ` +
              `stored hash ${record.fileHash} does not match current file hash ${currentHash}. ` +
              `The plugin is disabled; if the change is expected, enable it again to approve the new file.`,
          );
          if (record.enabled) {
            record = await this.prisma.installedPlugin.update({
              where: { name: plugin.name },
              data: { enabled: false },
            });
          }
        } else if (!record.fileHash && currentHash) {
          // No stored hash yet (plugin was recorded before this feature existed) — store it now.
          await this.prisma.installedPlugin.update({
            where: { name: plugin.name },
            data: { fileHash: currentHash },
          });
        }

        // Update the version in case it changed. The trusted hash changes
        // only when an admin enables the plugin, not with a version bump.
        if (record.version !== plugin.version) {
          await this.prisma.installedPlugin.update({
            where: { name: plugin.name },
            data: { version: plugin.version },
          });
        }
      }

      // Register in the in-memory registry with the persisted enabled state
      this.registry.register(plugin, record.enabled);

      if (record.enabled) {
        const context = this.buildContext(
          plugin,
          record.config as Record<string, any> | null,
        );
        await this.invokeLifecycle(plugin, 'onEnable', context);
      }
    } catch (err) {
      this.logger.error(
        `Failed to install/sync plugin '${plugin.name}': ${(err as Error).message}`,
      );
    }
  }

  // ─── Admin Operations ─────────────────────────────────────────────────────

  async listPlugins(): Promise<PluginSummary[]> {
    const records = await this.prisma.installedPlugin.findMany({
      orderBy: { installedAt: 'asc' },
    });

    return records.map((r) => ({
      name: r.name,
      version: r.version,
      description: this.registry.get(r.name)?.plugin.description,
      type: r.type,
      enabled: r.enabled,
      config: r.config as Record<string, any> | null,
      installedAt: r.installedAt,
      updatedAt: r.updatedAt,
    }));
  }

  async getPlugin(name: string): Promise<PluginSummary> {
    const record = await this.prisma.installedPlugin.findUnique({
      where: { name },
    });

    if (!record) {
      throw new NotFoundException(`Plugin '${name}' not found`);
    }

    return {
      name: record.name,
      version: record.version,
      description: this.registry.get(name)?.plugin.description,
      type: record.type,
      enabled: record.enabled,
      config: record.config as Record<string, any> | null,
      installedAt: record.installedAt,
      updatedAt: record.updatedAt,
    };
  }

  async enablePlugin(name: string): Promise<PluginSummary> {
    const record = await this.prisma.installedPlugin.findUnique({
      where: { name },
    });
    if (!record) throw new NotFoundException(`Plugin '${name}' not found`);
    if (record.enabled)
      throw new ConflictException(`Plugin '${name}' is already enabled`);

    // Enabling approves the plugin's current file as the trusted baseline.
    const path = this.sourcePaths.get(name);
    const fileHash = path ? this.computeFileHash(path) : null;
    await this.prisma.installedPlugin.update({
      where: { name },
      data: { enabled: true, ...(fileHash ? { fileHash } : {}) },
    });

    const entry = this.registry.get(name);
    if (entry) {
      this.registry.setEnabled(name, true);
      const context = this.buildContext(
        entry.plugin,
        record.config as Record<string, any> | null,
      );
      await this.invokeLifecycle(entry.plugin, 'onEnable', context);
    }

    this.logger.log(`Plugin '${name}' enabled.`);
    await this.bus.publish(TOPIC, { name });
    return this.getPlugin(name);
  }

  async disablePlugin(name: string): Promise<PluginSummary> {
    const record = await this.prisma.installedPlugin.findUnique({
      where: { name },
    });
    if (!record) throw new NotFoundException(`Plugin '${name}' not found`);
    if (!record.enabled)
      throw new ConflictException(`Plugin '${name}' is already disabled`);

    await this.prisma.installedPlugin.update({
      where: { name },
      data: { enabled: false },
    });

    const entry = this.registry.get(name);
    if (entry) {
      this.registry.setEnabled(name, false);
      const context = this.buildContext(
        entry.plugin,
        record.config as Record<string, any> | null,
      );
      await this.invokeLifecycle(entry.plugin, 'onDisable', context);
    }

    this.logger.log(`Plugin '${name}' disabled.`);
    await this.bus.publish(TOPIC, { name });
    return this.getPlugin(name);
  }

  async uninstallPlugin(name: string): Promise<void> {
    const record = await this.prisma.installedPlugin.findUnique({
      where: { name },
    });
    if (!record) throw new NotFoundException(`Plugin '${name}' not found`);

    const entry = this.registry.get(name);
    if (entry) {
      const context = this.buildContext(
        entry.plugin,
        record.config as Record<string, any> | null,
      );
      await this.invokeLifecycle(entry.plugin, 'onUninstall', context);
      this.registry.unregister(name);
    }

    await this.prisma.installedPlugin.delete({ where: { name } });
    this.logger.log(`Plugin '${name}' uninstalled.`);
    await this.bus.publish(TOPIC, { name });
  }

  // ─── Extension Point Dispatch ─────────────────────────────────────────────

  /**
   * Dispatch an event to all enabled EventListenerPlugin instances that
   * subscribe to the given event type. Each plugin is called in isolation.
   */
  async dispatchEvent(event: {
    type: string;
    realmId?: string;
    userId?: string;
    sessionId?: string;
    clientId?: string;
    ipAddress?: string;
    error?: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    const listeners =
      this.registry.getEnabledByType<EventListenerPlugin>('event-listener');

    for (const listener of listeners) {
      if (
        listener.subscribedEvents.includes('*') ||
        listener.subscribedEvents.includes(event.type)
      ) {
        try {
          await listener.onEvent({
            ...event,
            timestamp: new Date().toISOString(),
          });
        } catch (err) {
          this.logger.warn(
            `EventListenerPlugin '${listener.name}' threw on event '${event.type}': ${(err as Error).message}`,
          );
        }
      }
    }
  }

  /**
   * Run the token payload through all enabled TokenEnrichmentPlugin instances.
   * Each plugin receives the current (possibly already enriched) token payload
   * and may return a modified version. Failures fall back to the previous value.
   */
  async enrichToken(
    tokenPayload: Record<string, unknown>,
    user: any,
    realm: string,
  ): Promise<Record<string, unknown>> {
    const enrichers =
      this.registry.getEnabledByType<TokenEnrichmentPlugin>('token-enrichment');

    let result = { ...tokenPayload };

    for (const enricher of enrichers) {
      try {
        /* eslint-disable @typescript-eslint/no-unsafe-assignment */
        result = await enricher.enrichToken(result, user, realm);
      } catch (err) {
        this.logger.warn(
          `TokenEnrichmentPlugin '${enricher.name}' threw during enrichment: ${(err as Error).message}`,
        );
        // Keep previous value on failure
      }
    }

    return result;
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private buildContext(
    plugin: IdenplanePlugin,
    config: Record<string, any> | null,
  ): PluginContext {
    return {
      prisma: this.prisma,
      logger: new Logger(`Plugin:${plugin.name}`),
      config: config ?? {},
    };
  }

  /**
   * Invoke a lifecycle hook on a plugin, isolating any thrown errors.
   */
  private async invokeLifecycle(
    plugin: IdenplanePlugin,
    hook: 'onInstall' | 'onEnable' | 'onDisable' | 'onUninstall',
    context: PluginContext,
  ): Promise<void> {
    // Bind at the point of extraction rather than pulling the method off the
    // object and restoring `this` later with .call(). The previous form was
    // correct — .call(plugin, ...) rebound it — but it left an unbound method
    // reference in a local, which typescript-eslint 8.65's unbound-method rule
    // reports: a plugin author reading this could reasonably pass `fn` on,
    // and it would then be invoked with the wrong `this`.
    const fn = plugin[hook]?.bind(plugin);
    if (typeof fn !== 'function') return;

    try {
      await fn(context);
    } catch (err) {
      this.logger.warn(
        `Plugin '${plugin.name}' threw during '${hook}': ${(err as Error).message}`,
      );
    }
  }

  // ─── Type-narrowing helpers exposed for integration ───────────────────────

  isEventListener(p: IdenplanePlugin): p is EventListenerPlugin {
    return isEventListenerPlugin(p);
  }

  isTokenEnrichment(p: IdenplanePlugin): p is TokenEnrichmentPlugin {
    return isTokenEnrichmentPlugin(p);
  }
}
