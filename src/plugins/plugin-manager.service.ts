import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ConflictException,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { isDeepStrictEqual } from 'node:util';
import { PrismaService } from '../prisma/prisma.service.js';
import { MAX_PLUGIN_CONFIG_BYTES } from './plugins.dto.js';
import { PluginLoaderService } from './plugin-loader.service.js';
import { PluginRegistry } from './plugin-registry.js';
import { CacheBusService } from '../cache/cache-bus.service.js';

import type {
  AuthProviderField,
  AuthProviderPlugin,
  AuthProviderRequest,
  AuthResult,
  IdenplanePlugin,
  PluginContext,
  EventListenerPlugin,
  TokenEnrichmentPlugin,
} from './plugin.interface.js';
import {
  isAuthProviderPlugin,
  isEventListenerPlugin,
  isTokenEnrichmentPlugin,
} from './plugin.interface.js';

/** Bus topic: the installed state or configuration of a plugin changed. */
const TOPIC = 'plugin-state';

/** How long an `auth-provider` plugin may take to answer; then it fails. */
export const AUTH_PROVIDER_TIMEOUT_MS = 10_000;
/** The most fields an `auth-provider` step's page shows. */
export const MAX_AUTH_PROVIDER_FIELDS = 10;
/** The longest value of one field passed to an `auth-provider` plugin. */
export const MAX_AUTH_PROVIDER_FIELD_LENGTH = 2048;

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const AUTOCOMPLETE = /^[a-z0-9 -]{1,50}$/;
const DEFAULT_AUTH_PROVIDER_FIELDS: readonly AuthProviderField[] = [
  { name: 'code', label: 'Code', type: 'text', autocomplete: 'one-time-code' },
];

/**
 * The fields an `auth-provider` plugin's step page shows: the declared ones
 * that are well formed (a valid name, once; a label; a known type), at most
 * MAX_AUTH_PROVIDER_FIELDS. One `code` field when the plugin declares none
 * (or none usable).
 */
export function authProviderFields(
  plugin: Pick<AuthProviderPlugin, 'fields'>,
): AuthProviderField[] {
  const declared: unknown = plugin.fields;
  const out: AuthProviderField[] = [];
  if (Array.isArray(declared)) {
    for (const raw of declared as unknown[]) {
      if (out.length >= MAX_AUTH_PROVIDER_FIELDS) break;
      if (!raw || typeof raw !== 'object') continue;
      const f = raw as Record<string, unknown>;
      const name = f['name'];
      if (typeof name !== 'string' || !FIELD_NAME.test(name)) continue;
      if (out.some((o) => o.name === name)) continue;
      const label =
        typeof f['label'] === 'string' && f['label'].trim()
          ? f['label'].slice(0, 100)
          : name;
      const autocomplete =
        typeof f['autocomplete'] === 'string' &&
        AUTOCOMPLETE.test(f['autocomplete'])
          ? f['autocomplete']
          : undefined;
      out.push({
        name,
        label,
        type: f['type'] === 'password' ? 'password' : 'text',
        ...(autocomplete ? { autocomplete } : {}),
      });
    }
  }
  return out.length ? out : DEFAULT_AUTH_PROVIDER_FIELDS.map((f) => ({ ...f }));
}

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
  private readonly changes = new Map<string, Promise<unknown>>();
  private readonly activeConfigs = new WeakMap<
    IdenplanePlugin,
    Record<string, unknown>
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly loader: PluginLoaderService,
    private readonly registry: PluginRegistry,
    private readonly bus: CacheBusService,
  ) {
    // An admin's change reaches one instance. The others follow it here
    // and reread every state after a gap in the channel.
    bus.onMessage(TOPIC, (message) => {
      void this.followRemoteChange((message as { name: string }).name).catch(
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

  // A reload must finish before a later disable, uninstall or bus message
  // for this plugin can run its hooks. Other plugins remain independent.
  private async inOrder<T>(name: string, change: () => Promise<T>): Promise<T> {
    const previous = this.changes.get(name) ?? Promise.resolve();
    const next = previous.then(change, change);
    this.changes.set(name, next);
    try {
      return await next;
    } finally {
      if (this.changes.get(name) === next) this.changes.delete(name);
    }
  }

  /**
   * Brings this instance's registry in line with the database for one
   * plugin. A no-op where it already is, such as on the instance that made
   * the change. The plugin's own cleanup on uninstall (onUninstall) ran once,
   * there; here the plugin is only disabled and dropped.
   */
  private followRemoteChange(name: string): Promise<void> {
    return this.inOrder(name, async () => {
      const entry = this.registry.get(name);
      if (!entry) return;
      const record = await this.prisma.installedPlugin.findUnique({
        where: { name },
      });
      const enabled = record?.enabled ?? false;
      if (entry.enabled !== enabled) {
        this.logger.log(
          `Plugin '${name}' ${enabled ? 'enabled' : 'disabled'} elsewhere; following.`,
        );
      }
      await this.applyState(name, enabled, record?.config ?? null);
      if (!record) this.registry.unregister(name);
    });
  }

  private async applyState(
    name: string,
    enabled: boolean,
    stored: Prisma.JsonValue | null,
  ): Promise<void> {
    const entry = this.registry.get(name);
    if (!entry) return;
    const config = (stored ?? {}) as Record<string, unknown>;
    const previous =
      this.activeConfigs.get(entry.plugin) ?? (enabled ? {} : config);
    if (
      entry.enabled === enabled &&
      (!enabled || isDeepStrictEqual(previous, config))
    ) {
      return;
    }

    if (entry.enabled) {
      this.registry.setEnabled(name, false);
      await this.invokeLifecycle(
        entry.plugin,
        'onDisable',
        this.buildContext(entry.plugin, previous),
      );
    }
    if (enabled) {
      await this.invokeLifecycle(
        entry.plugin,
        'onEnable',
        this.buildContext(entry.plugin, config),
      );
      // Consumers such as plugin themes read the plugin on notification.
      this.registry.setEnabled(name, true);
    }
  }

  private async resyncFromDatabase(): Promise<void> {
    for (const name of this.registry.getAll().map((e) => e.plugin.name)) {
      await this.followRemoteChange(name);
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

  async replaceConfig(
    name: string,
    config: Prisma.InputJsonObject,
  ): Promise<void> {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new BadRequestException('config must be a JSON object');
    }
    if (Buffer.byteLength(JSON.stringify(config)) > MAX_PLUGIN_CONFIG_BYTES) {
      throw new BadRequestException(
        `config must be at most ${MAX_PLUGIN_CONFIG_BYTES} bytes`,
      );
    }

    await this.inOrder(name, async () => {
      const record = await this.prisma.installedPlugin
        .update({
          where: { name },
          data: { config },
        })
        .catch((error: unknown) => {
          if ((error as { code?: string })?.code === 'P2025') {
            throw new NotFoundException(`Plugin '${name}' not found`);
          }
          // Prisma errors can quote the data passed to update.
          throw new InternalServerErrorException(
            'Could not save plugin configuration',
          );
        });
      await this.applyState(name, record.enabled, record.config);
      await this.bus.publish(TOPIC, { name });
    });
  }

  enablePlugin(name: string): Promise<PluginSummary> {
    return this.inOrder(name, () => this.setPluginEnabled(name, true));
  }

  disablePlugin(name: string): Promise<PluginSummary> {
    return this.inOrder(name, () => this.setPluginEnabled(name, false));
  }

  private async setPluginEnabled(
    name: string,
    enabled: boolean,
  ): Promise<PluginSummary> {
    const record = await this.prisma.installedPlugin.findUnique({
      where: { name },
    });
    if (!record) throw new NotFoundException(`Plugin '${name}' not found`);
    const state = enabled ? 'enabled' : 'disabled';
    if (record.enabled === enabled)
      throw new ConflictException(`Plugin '${name}' is already ${state}`);

    // Enabling approves the plugin's current file as the trusted baseline.
    const path = enabled && this.sourcePaths.get(name);
    const fileHash = path ? this.computeFileHash(path) : null;
    const updated = await this.prisma.installedPlugin.update({
      where: { name },
      data: { enabled, ...(fileHash ? { fileHash } : {}) },
    });
    await this.applyState(name, enabled, updated.config);
    this.logger.log(`Plugin '${name}' ${state}.`);
    await this.bus.publish(TOPIC, { name });
    return this.getPlugin(name);
  }

  uninstallPlugin(name: string): Promise<void> {
    return this.inOrder(name, () => this.uninstall(name));
  }

  private async uninstall(name: string): Promise<void> {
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

  /**
   * The enabled `auth-provider` plugin called `name`, or null when there is
   * none on this instance (not loaded here, disabled, or another type).
   */
  getAuthProvider(name: string): AuthProviderPlugin | null {
    const entry = this.registry.get(name);
    if (!entry?.enabled || !isAuthProviderPlugin(entry.plugin)) return null;
    return entry.plugin;
  }

  /**
   * Runs a flow step through the `auth-provider` plugin `name`. Fails
   * closed: it throws (and the sign-in ends) when the plugin is not enabled
   * here or in the database, throws itself, takes longer than
   * AUTH_PROVIDER_TIMEOUT_MS, or answers with something that is not an
   * AuthResult. The plugin gets copies: only the declared fields (strings),
   * the realm's name, and the request (frozen), never server objects.
   */
  async authenticateWithProvider(
    name: string,
    credentials: Record<string, string>,
    request: Omit<AuthProviderRequest, 'config'>,
  ): Promise<AuthResult> {
    const plugin = this.getAuthProvider(name);
    if (!plugin) {
      throw new Error(`Auth-provider plugin '${name}' is not enabled`);
    }
    // The registry follows the database through the cache bus; read the
    // database too, so a plugin disabled a moment ago is not called.
    const record = await this.prisma.installedPlugin.findUnique({
      where: { name },
    });
    if (!record?.enabled) {
      throw new Error(`Auth-provider plugin '${name}' is not enabled`);
    }
    const fields = authProviderFields(plugin).map((f) => f.name);
    const input: Record<string, string> = Object.create(null) as Record<
      string,
      string
    >;
    for (const field of fields) {
      const value = credentials[field];
      input[field] =
        typeof value === 'string'
          ? value.slice(0, MAX_AUTH_PROVIDER_FIELD_LENGTH)
          : '';
    }
    const config = structuredClone(
      (record.config ?? {}) as Record<string, unknown>,
    );
    const frozenRequest: AuthProviderRequest = Object.freeze({
      ...request,
      user: request.user ? Object.freeze({ ...request.user }) : null,
      config,
    });

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `Auth-provider plugin '${name}' did not answer within ${AUTH_PROVIDER_TIMEOUT_MS} ms`,
            ),
          ),
        AUTH_PROVIDER_TIMEOUT_MS,
      );
    });
    let raw: unknown;
    try {
      raw = await Promise.race([
        plugin.authenticate(input, request.realmName, frozenRequest),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }

    if (
      !raw ||
      typeof raw !== 'object' ||
      typeof (raw as AuthResult).success !== 'boolean'
    ) {
      throw new Error(
        `Auth-provider plugin '${name}' returned something that is not an AuthResult`,
      );
    }
    const result = raw as AuthResult;
    if (result.success && typeof result.userId !== 'string') {
      throw new Error(
        `Auth-provider plugin '${name}' reported success without a userId`,
      );
    }
    return {
      success: result.success,
      ...(result.success ? { userId: result.userId } : {}),
      ...(typeof result.error === 'string' ? { error: result.error } : {}),
      locked: result.locked === true,
    };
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
    // Hooks may mutate their context. Keep the applied settings separate
    // for comparisons on bus echoes and after reconnecting.
    if (hook === 'onEnable') {
      this.activeConfigs.set(plugin, context.config);
      context.config = structuredClone(context.config);
    } else if (hook === 'onDisable' || hook === 'onUninstall') {
      this.activeConfigs.delete(plugin);
    }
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
    } catch {
      this.logger.warn(`Plugin '${plugin.name}' threw during '${hook}'.`);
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
