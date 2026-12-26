import {
  BadRequestException,
  NotFoundException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { PluginManagerService } from './plugin-manager.service.js';
import { MAX_PLUGIN_CONFIG_BYTES } from './plugins.dto.js';
import { PluginRegistry } from './plugin-registry.js';
import { PluginLoaderService } from './plugin-loader.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type {
  EventListenerPlugin,
  TokenEnrichmentPlugin,
  PluginEvent,
} from './plugin.interface.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

const makeEventListenerPlugin = (
  name = 'test-listener',
): EventListenerPlugin => ({
  name,
  version: '1.0.0',
  description: 'A test event listener',
  type: 'event-listener',
  subscribedEvents: ['user.login'],
  onEvent: jest.fn().mockResolvedValue(undefined),
  onInstall: jest.fn().mockResolvedValue(undefined),
  onEnable: jest.fn().mockResolvedValue(undefined),
  onDisable: jest.fn().mockResolvedValue(undefined),
  onUninstall: jest.fn().mockResolvedValue(undefined),
});

const makeEnrichmentPlugin = (
  name = 'test-enricher',
): TokenEnrichmentPlugin => ({
  name,
  version: '1.0.0',
  type: 'token-enrichment',
  enrichToken: jest.fn().mockImplementation(async (token: any) => ({
    ...token,
    enriched: true,
  })),
});

const makeDbRecord = (overrides: Partial<any> = {}) => ({
  id: 'uuid-1',
  name: 'test-listener',
  version: '1.0.0',
  type: 'event-listener',
  enabled: true,
  config: null,
  installedAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('PluginManagerService', () => {
  let service: PluginManagerService;
  let prisma: MockPrismaService;
  let registry: PluginRegistry;
  let loader: PluginLoaderService;
  const publish = jest.fn();

  beforeEach(() => {
    prisma = createMockPrismaService();
    registry = new PluginRegistry();
    loader = {
      discoverAll: jest.fn().mockResolvedValue([]),
      discoverFromDirectory: jest.fn().mockResolvedValue([]),
      discoverFromNpm: jest.fn().mockResolvedValue([]),
      validatePlugin: jest.fn().mockReturnValue(true),
    } as any;

    // A bus that reaches no other instance (see the cross-instance tests).
    const bus = {
      onMessage: jest.fn(),
      onReset: jest.fn(),
      publish,
    };
    service = new PluginManagerService(
      prisma as any,
      loader,
      registry,
      bus as any,
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ─── onModuleInit / loadAndSyncPlugins ──────────────────────────────────

  describe('onModuleInit', () => {
    it('should call discoverAll and register discovered plugins', async () => {
      const plugin = makeEventListenerPlugin();
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/test' },
      ]);

      prisma.installedPlugin.findUnique.mockResolvedValue(null);
      prisma.installedPlugin.create.mockResolvedValue(makeDbRecord());

      await service.onModuleInit();

      expect(loader.discoverAll).toHaveBeenCalled();
      expect(registry.size).toBe(1);
    });

    it('should sync existing plugin state from the database', async () => {
      const plugin = makeEventListenerPlugin();
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/test' },
      ]);

      // Plugin already in DB, but disabled
      prisma.installedPlugin.findUnique.mockResolvedValue(
        makeDbRecord({ enabled: false }),
      );
      prisma.installedPlugin.update.mockResolvedValue(
        makeDbRecord({ enabled: false }),
      );

      await service.onModuleInit();

      expect(registry.isEnabled('test-listener')).toBe(false);
    });

    it('installs a new plugin disabled, with its file hash as the baseline', async () => {
      const plugin = makeEventListenerPlugin();
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/test' },
      ]);
      jest.spyOn(service as any, 'computeFileHash').mockReturnValue('hash-a');
      prisma.installedPlugin.findUnique.mockResolvedValue(null);
      prisma.installedPlugin.create.mockResolvedValue(
        makeDbRecord({ enabled: false, fileHash: 'hash-a' }),
      );

      await service.onModuleInit();

      expect(prisma.installedPlugin.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ enabled: false, fileHash: 'hash-a' }),
        }),
      );
      expect(registry.isEnabled('test-listener')).toBe(false);
      expect(plugin.onEnable).not.toHaveBeenCalled();
    });

    it('disables a plugin whose file changed since it was enabled', async () => {
      const plugin = makeEventListenerPlugin();
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/test' },
      ]);
      jest.spyOn(service as any, 'computeFileHash').mockReturnValue('hash-b');
      prisma.installedPlugin.findUnique.mockResolvedValue(
        makeDbRecord({ enabled: true, fileHash: 'hash-a' }),
      );
      prisma.installedPlugin.update.mockResolvedValue(
        makeDbRecord({ enabled: false, fileHash: 'hash-a' }),
      );

      await service.onModuleInit();

      expect(prisma.installedPlugin.update).toHaveBeenCalledWith({
        where: { name: 'test-listener' },
        data: { enabled: false },
      });
      expect(registry.isEnabled('test-listener')).toBe(false);
      expect(plugin.onEnable).not.toHaveBeenCalled();
    });

    it('does not move the trusted hash with a version bump', async () => {
      const plugin = { ...makeEventListenerPlugin(), version: '2.0.0' };
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/test' },
      ]);
      jest.spyOn(service as any, 'computeFileHash').mockReturnValue('hash-b');
      prisma.installedPlugin.findUnique.mockResolvedValue(
        makeDbRecord({ enabled: true, version: '1.0.0', fileHash: 'hash-a' }),
      );
      prisma.installedPlugin.update.mockResolvedValue(
        makeDbRecord({ enabled: false, fileHash: 'hash-a' }),
      );

      await service.onModuleInit();

      const writes = prisma.installedPlugin.update.mock.calls.map(
        (c: any[]) => c[0].data,
      );
      expect(writes).toContainEqual({ version: '2.0.0' });
      expect(writes.some((d: Record<string, unknown>) => 'fileHash' in d)).toBe(
        false,
      );
    });

    it('should persist a new plugin to the database with onInstall lifecycle', async () => {
      const plugin = makeEventListenerPlugin();
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/test' },
      ]);

      prisma.installedPlugin.findUnique.mockResolvedValue(null);
      prisma.installedPlugin.create.mockResolvedValue(makeDbRecord());

      await service.onModuleInit();

      expect(prisma.installedPlugin.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'test-listener',
            type: 'event-listener',
          }),
        }),
      );
      expect(plugin.onInstall).toHaveBeenCalled();
    });

    // The existing lifecycle assertions use jest.fn() mocks, which are
    // indifferent to `this` — so they would pass whether or not the hook is
    // invoked with its plugin bound. A plugin written as an object with methods
    // that reach for `this` is the normal case, and the only thing that catches
    // a regression in how invokeLifecycle dispatches.
    it('invokes a lifecycle hook with `this` bound to the plugin', async () => {
      let seenName: string | undefined;
      const plugin = {
        ...makeEventListenerPlugin('this-aware'),
        onInstall(this: { name: string }) {
          seenName = this?.name;
          return Promise.resolve();
        },
      };

      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/this-aware' },
      ]);
      prisma.installedPlugin.findUnique.mockResolvedValue(null);
      prisma.installedPlugin.create.mockResolvedValue(
        makeDbRecord({ name: 'this-aware' }),
      );

      await service.onModuleInit();

      expect(seenName).toBe('this-aware');
    });

    it('should continue loading other plugins when one fails', async () => {
      const badPlugin = makeEventListenerPlugin('bad-plugin');
      const goodPlugin = makeEventListenerPlugin('good-plugin');

      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin: badPlugin, source: 'directory', sourcePath: '/plugins/bad' },
        {
          plugin: goodPlugin,
          source: 'directory',
          sourcePath: '/plugins/good',
        },
      ]);

      prisma.installedPlugin.findUnique
        .mockRejectedValueOnce(new Error('DB error'))
        .mockResolvedValueOnce(null);

      prisma.installedPlugin.create.mockResolvedValue(
        makeDbRecord({ name: 'good-plugin' }),
      );

      // Should not throw
      await service.onModuleInit();

      // good-plugin should still be in registry
      expect(registry.get('good-plugin')).toBeDefined();
    });
  });

  // ─── listPlugins ────────────────────────────────────────────────────────

  describe('listPlugins', () => {
    it('should return summaries from the database', async () => {
      prisma.installedPlugin.findMany.mockResolvedValue([makeDbRecord()]);

      const list = await service.listPlugins();

      expect(list).toHaveLength(1);
      expect(list[0].name).toBe('test-listener');
    });
  });

  // ─── getPlugin ──────────────────────────────────────────────────────────

  describe('getPlugin', () => {
    it('should return plugin summary for existing plugin', async () => {
      prisma.installedPlugin.findUnique.mockResolvedValue(makeDbRecord());

      const summary = await service.getPlugin('test-listener');

      expect(summary.name).toBe('test-listener');
      expect(summary.enabled).toBe(true);
    });

    it('should throw NotFoundException for unknown plugin', async () => {
      prisma.installedPlugin.findUnique.mockResolvedValue(null);

      await expect(service.getPlugin('no-such-plugin')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('replaceConfig', () => {
    it('writes just the config on a disabled plugin and uses it at the next enable', async () => {
      const plugin = makeEventListenerPlugin();
      registry.register(plugin, false);
      const config = { routes: ['east', 'north'] };
      prisma.installedPlugin.update
        .mockResolvedValueOnce(makeDbRecord({ enabled: false, config }))
        .mockResolvedValueOnce(makeDbRecord({ enabled: true, config }));
      prisma.installedPlugin.findUnique
        .mockResolvedValueOnce(makeDbRecord({ enabled: false, config }))
        .mockResolvedValueOnce(makeDbRecord({ enabled: true, config }));
      await service.replaceConfig(plugin.name, config);
      expect(prisma.installedPlugin.update).toHaveBeenCalledWith({
        where: { name: plugin.name },
        data: { config },
      });
      expect(publish.mock.calls).toEqual([
        ['plugin-state', { name: plugin.name }],
      ]);
      expect(registry.isEnabled(plugin.name)).toBe(false);
      expect(plugin.onEnable).not.toHaveBeenCalled();
      expect(plugin.onDisable).not.toHaveBeenCalled();
      await service.enablePlugin(plugin.name);
      expect(plugin.onEnable).toHaveBeenCalledWith(
        expect.objectContaining({ config }),
      );
    });

    it('counts UTF-8 bytes including JSON syntax and accepts the exact limit', async () => {
      const room = MAX_PLUGIN_CONFIG_BYTES - Buffer.byteLength('{"x":""}');
      const config = { x: 'م'.repeat(room / 2) };
      prisma.installedPlugin.update.mockResolvedValue(makeDbRecord({ config }));
      await service.replaceConfig('test-listener', config);
      await expect(
        service.replaceConfig('test-listener', { x: config.x + 'a' }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.installedPlugin.update).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(1);
    });

    it('returns 404 for a missing row and never announces a failed change', async () => {
      prisma.installedPlugin.update
        .mockRejectedValueOnce({ code: 'P2025' })
        .mockRejectedValueOnce(new Error('query included a private value'));
      await expect(service.replaceConfig('missing', {})).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.replaceConfig('test-listener', {})).rejects.toThrow(
        'Could not save plugin configuration',
      );
      expect(publish).not.toHaveBeenCalled();
    });

    it('clears old settings on a running plugin, isolates hook errors and omits their messages', async () => {
      const plugin = makeEventListenerPlugin();
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, sourcePath: '/plugins/test' },
      ]);
      const config = { region: 'east' };
      prisma.installedPlugin.findUnique.mockResolvedValue(
        makeDbRecord({ config }),
      );
      await service.onModuleInit();
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        (plugin.onDisable as jest.Mock).mockRejectedValue(
          new Error(JSON.stringify(config)),
        );
        prisma.installedPlugin.update.mockResolvedValue(
          makeDbRecord({ config: {} }),
        );
        await service.replaceConfig(plugin.name, {});
        expect(plugin.onDisable).toHaveBeenCalledWith(
          expect.objectContaining({ config }),
        );
        expect(plugin.onEnable).toHaveBeenLastCalledWith(
          expect.objectContaining({ config: {} }),
        );
        expect(warn).toHaveBeenCalled();
        expect(JSON.stringify(warn.mock.calls)).not.toContain('east');
      } finally {
        warn.mockRestore();
      }
    });
  });

  // ─── enablePlugin ───────────────────────────────────────────────────────

  describe('enablePlugin', () => {
    it('approves the current file as the trusted baseline', async () => {
      const plugin = makeEventListenerPlugin();
      (loader.discoverAll as jest.Mock).mockResolvedValue([
        { plugin, source: 'directory', sourcePath: '/plugins/test' },
      ]);
      const hash = jest
        .spyOn(service as any, 'computeFileHash')
        .mockReturnValue('hash-b');
      prisma.installedPlugin.findUnique.mockResolvedValue(
        makeDbRecord({ enabled: false, fileHash: 'hash-b' }),
      );
      await service.onModuleInit();
      prisma.installedPlugin.update.mockClear();
      prisma.installedPlugin.update.mockResolvedValue(
        makeDbRecord({ fileHash: 'hash-b' }),
      );

      prisma.installedPlugin.findUnique
        .mockResolvedValueOnce(
          makeDbRecord({ enabled: false, fileHash: 'hash-a' }),
        )
        .mockResolvedValueOnce(
          makeDbRecord({ enabled: true, fileHash: 'hash-b' }),
        );
      await service.enablePlugin('test-listener');

      expect(hash).toHaveBeenCalledWith('/plugins/test');
      expect(prisma.installedPlugin.update).toHaveBeenCalledWith({
        where: { name: 'test-listener' },
        data: { enabled: true, fileHash: 'hash-b' },
      });
    });

    it('should enable a disabled plugin', async () => {
      const plugin = makeEventListenerPlugin();
      registry.register(plugin, false);

      prisma.installedPlugin.findUnique
        .mockResolvedValueOnce(makeDbRecord({ enabled: false })) // for enablePlugin call
        .mockResolvedValueOnce(makeDbRecord({ enabled: true })); // for final getPlugin

      prisma.installedPlugin.update.mockResolvedValue(
        makeDbRecord({ enabled: true }),
      );

      const result = await service.enablePlugin('test-listener');

      expect(result).toMatchObject({ name: 'test-listener', enabled: true });
      expect(prisma.installedPlugin.update).toHaveBeenCalledWith({
        where: { name: 'test-listener' },
        data: { enabled: true },
      });
      expect(registry.isEnabled('test-listener')).toBe(true);
      expect(plugin.onEnable).toHaveBeenCalled();
    });

    it('should throw NotFoundException for unknown plugin', async () => {
      prisma.installedPlugin.findUnique.mockResolvedValue(null);
      await expect(service.enablePlugin('missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ConflictException when plugin is already enabled', async () => {
      prisma.installedPlugin.findUnique.mockResolvedValue(
        makeDbRecord({ enabled: true }),
      );
      await expect(service.enablePlugin('test-listener')).rejects.toThrow(
        ConflictException,
      );
    });
  });

  // ─── disablePlugin ──────────────────────────────────────────────────────

  describe('disablePlugin', () => {
    it('should disable an enabled plugin', async () => {
      const plugin = makeEventListenerPlugin();
      registry.register(plugin, true);

      prisma.installedPlugin.findUnique
        .mockResolvedValueOnce(makeDbRecord({ enabled: true })) // for disablePlugin
        .mockResolvedValueOnce(makeDbRecord({ enabled: false })); // for getPlugin

      prisma.installedPlugin.update.mockResolvedValue(
        makeDbRecord({ enabled: false }),
      );

      await service.disablePlugin('test-listener');

      expect(registry.isEnabled('test-listener')).toBe(false);
      expect(plugin.onDisable).toHaveBeenCalled();
    });

    it('should throw NotFoundException for unknown plugin', async () => {
      prisma.installedPlugin.findUnique.mockResolvedValue(null);
      await expect(service.disablePlugin('missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ConflictException when plugin is already disabled', async () => {
      prisma.installedPlugin.findUnique.mockResolvedValue(
        makeDbRecord({ enabled: false }),
      );
      await expect(service.disablePlugin('test-listener')).rejects.toThrow(
        ConflictException,
      );
    });
  });

  // ─── uninstallPlugin ────────────────────────────────────────────────────

  describe('uninstallPlugin', () => {
    it('should call onUninstall, remove from registry, and delete from DB', async () => {
      const plugin = makeEventListenerPlugin();
      registry.register(plugin, true);

      prisma.installedPlugin.findUnique.mockResolvedValue(makeDbRecord());
      prisma.installedPlugin.delete.mockResolvedValue(makeDbRecord());

      await service.uninstallPlugin('test-listener');

      expect(plugin.onUninstall).toHaveBeenCalled();
      expect(registry.get('test-listener')).toBeUndefined();
      expect(prisma.installedPlugin.delete).toHaveBeenCalledWith({
        where: { name: 'test-listener' },
      });
    });

    it('should throw NotFoundException for unknown plugin', async () => {
      prisma.installedPlugin.findUnique.mockResolvedValue(null);
      await expect(service.uninstallPlugin('missing')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── dispatchEvent ──────────────────────────────────────────────────────

  describe('dispatchEvent', () => {
    it('should call onEvent on matching enabled event-listener plugins', async () => {
      const plugin = makeEventListenerPlugin();
      registry.register(plugin, true);

      await service.dispatchEvent({ type: 'user.login', realmId: 'realm-1' });

      expect(plugin.onEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'user.login', realmId: 'realm-1' }),
      );
    });

    it('should not call onEvent for non-subscribed event types', async () => {
      const plugin = makeEventListenerPlugin(); // subscribes to 'user.login'
      registry.register(plugin, true);

      await service.dispatchEvent({ type: 'user.logout' });

      expect(plugin.onEvent).not.toHaveBeenCalled();
    });

    it('should call onEvent for wildcard subscribed plugins', async () => {
      const plugin = makeEventListenerPlugin();
      plugin.subscribedEvents = ['*'];
      registry.register(plugin, true);

      await service.dispatchEvent({ type: 'anything.happened' });

      expect(plugin.onEvent).toHaveBeenCalled();
    });

    it('should not call onEvent on disabled plugins', async () => {
      const plugin = makeEventListenerPlugin();
      registry.register(plugin, false);

      await service.dispatchEvent({ type: 'user.login' });

      expect(plugin.onEvent).not.toHaveBeenCalled();
    });

    it('should isolate plugin errors and continue', async () => {
      const badPlugin = makeEventListenerPlugin('bad');
      badPlugin.subscribedEvents = ['*'];
      (badPlugin.onEvent as jest.Mock).mockRejectedValue(
        new Error('plugin crash'),
      );

      const goodPlugin = makeEventListenerPlugin('good');
      goodPlugin.subscribedEvents = ['*'];

      registry.register(badPlugin, true);
      registry.register(goodPlugin, true);

      // Should not throw
      await service.dispatchEvent({ type: 'user.login' });

      expect(goodPlugin.onEvent).toHaveBeenCalled();
    });
  });

  // ─── enrichToken ────────────────────────────────────────────────────────

  describe('enrichToken', () => {
    it('should return token unchanged when no enrichment plugins are registered', async () => {
      const token = { sub: 'user-1', iss: 'https://auth.example.com' };
      const result = await service.enrichToken(token, {}, 'my-realm');
      expect(result).toEqual(token);
    });

    it('should apply enrichment plugin and return enriched token', async () => {
      const plugin = makeEnrichmentPlugin();
      registry.register(plugin, true);

      const token = { sub: 'user-1' };
      const result = await service.enrichToken(token, {}, 'my-realm');

      expect(result).toMatchObject({ sub: 'user-1', enriched: true });
      expect(plugin.enrichToken).toHaveBeenCalledWith(token, {}, 'my-realm');
    });

    it('should chain multiple enrichment plugins', async () => {
      const p1 = makeEnrichmentPlugin('enricher-1');
      (p1.enrichToken as jest.Mock).mockImplementation(async (t: any) => ({
        ...t,
        claim1: 'value1',
      }));

      const p2 = makeEnrichmentPlugin('enricher-2');
      (p2.enrichToken as jest.Mock).mockImplementation(async (t: any) => ({
        ...t,
        claim2: 'value2',
      }));

      registry.register(p1, true);
      registry.register(p2, true);

      const result = await service.enrichToken({ sub: 'user-1' }, {}, 'realm');

      expect(result).toMatchObject({
        sub: 'user-1',
        claim1: 'value1',
        claim2: 'value2',
      });
    });

    it('should fall back to previous value when an enrichment plugin throws', async () => {
      const plugin = makeEnrichmentPlugin();
      (plugin.enrichToken as jest.Mock).mockRejectedValue(
        new Error('enrichment failed'),
      );
      registry.register(plugin, true);

      const token = { sub: 'user-1' };
      const result = await service.enrichToken(token, {}, 'realm');

      // Falls back to original token on error
      expect(result).toEqual(token);
    });

    it('should skip disabled enrichment plugins', async () => {
      const plugin = makeEnrichmentPlugin();
      registry.register(plugin, false);

      const token = { sub: 'user-1' };
      await service.enrichToken(token, {}, 'realm');

      expect(plugin.enrichToken).not.toHaveBeenCalled();
    });
  });
});

describe('PluginManagerService across instances', () => {
  /** A bus shared by the instances of one test, delivering to each. */
  const sharedBus = () => {
    const handlers: Array<{ topic: string; fn: (p: unknown) => void }> = [];
    const resets: Array<() => void> = [];
    return {
      reset: () => resets.forEach((r) => r()),
      forInstance: () => ({
        onMessage: (topic: string, fn: (p: unknown) => void) =>
          handlers.push({ topic, fn }),
        onReset: (fn: () => void) => resets.push(fn),
        publish: async (topic: string, payload: unknown) =>
          handlers
            .filter((h) => h.topic === topic)
            .forEach((h) => h.fn(payload)),
      }),
    };
  };
  const flush = () => new Promise((r) => setImmediate(r));

  const instance = (
    prisma: MockPrismaService,
    bus: ReturnType<typeof sharedBus>,
  ) => {
    const registry = new PluginRegistry();
    const plugin = makeEventListenerPlugin();
    registry.register(plugin, true);
    const service = new PluginManagerService(
      prisma as any,
      {} as any,
      registry,
      bus.forInstance() as any,
    );
    return { registry, plugin, service };
  };

  it('reloads changed settings once per instance and catches up after a missed message', async () => {
    const prisma = createMockPrismaService();
    const bus = sharedBus();
    const a = instance(prisma, bus);
    const b = instance(prisma, bus);
    const config = { region: 'east', options: [1, 2] };
    let stored = makeDbRecord({ config });
    prisma.installedPlugin.findUnique.mockImplementation(async () => stored);
    prisma.installedPlugin.update.mockResolvedValue(stored);
    (a.plugin.onEnable as jest.Mock).mockImplementation(({ config }) => {
      config.region = 'local';
    });
    await a.service.replaceConfig(a.plugin.name, config);
    await flush();
    stored = makeDbRecord({ config: { options: [1, 2], region: 'east' } });
    bus.reset();
    await flush();
    for (const { plugin, registry } of [a, b]) {
      expect(plugin.onDisable).toHaveBeenCalledTimes(1);
      expect(plugin.onEnable).toHaveBeenCalledTimes(1);
      expect(registry.isEnabled(plugin.name)).toBe(true);
    }
    expect(b.plugin.onEnable).toHaveBeenCalledWith(
      expect.objectContaining({ config }),
    );
    stored = makeDbRecord({ config: { region: 'west' } });
    bus.reset();
    await flush();
    expect(b.plugin.onDisable).toHaveBeenLastCalledWith(
      expect.objectContaining({ config }),
    );
    expect(b.plugin.onEnable).toHaveBeenLastCalledWith(
      expect.objectContaining({ config: { region: 'west' } }),
    );
  });

  it('honours a disable that arrives during a reload', async () => {
    const prisma = createMockPrismaService();
    const bus = sharedBus();
    const { plugin, registry, service } = instance(prisma, bus);
    let stored = makeDbRecord({ config: { mode: 'on' } });
    prisma.installedPlugin.update.mockResolvedValue(stored);
    prisma.installedPlugin.findUnique.mockImplementation(async () => stored);
    let finish!: () => void;
    (plugin.onEnable as jest.Mock).mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const save = service.replaceConfig(plugin.name, { mode: 'on' });
    await flush();
    expect(plugin.onEnable).toHaveBeenCalled();
    stored = makeDbRecord({ enabled: false });
    bus.reset();
    finish();
    await save;
    await flush();
    expect(registry.isEnabled(plugin.name)).toBe(false);
    expect(plugin.onDisable).toHaveBeenCalledTimes(2);
  });

  it('stops a plugin on every instance when one of them disables it', async () => {
    const prisma = createMockPrismaService();
    const bus = sharedBus();
    const a = instance(prisma, bus);
    const b = instance(prisma, bus);
    let stored = makeDbRecord({ enabled: true });
    prisma.installedPlugin.findUnique.mockImplementation(async () => stored);
    prisma.installedPlugin.update.mockImplementation(async () => {
      stored = makeDbRecord({ enabled: false });
      return stored;
    });

    await a.service.disablePlugin('test-listener');
    await flush();

    expect(a.registry.isEnabled('test-listener')).toBe(false);
    expect(b.registry.isEnabled('test-listener')).toBe(false);
    // Each instance ran its own onDisable, once.
    expect(a.plugin.onDisable).toHaveBeenCalledTimes(1);
    expect(b.plugin.onDisable).toHaveBeenCalledTimes(1);
  });

  it('runs onUninstall once, where the request landed, and drops the plugin elsewhere', async () => {
    const prisma = createMockPrismaService();
    const bus = sharedBus();
    const a = instance(prisma, bus);
    const b = instance(prisma, bus);
    let stored: unknown = makeDbRecord({ enabled: true });
    prisma.installedPlugin.findUnique.mockImplementation(async () => stored);
    prisma.installedPlugin.delete.mockImplementation(async () => {
      stored = null;
      return makeDbRecord();
    });

    await a.service.uninstallPlugin('test-listener');
    await flush();

    expect(a.plugin.onUninstall).toHaveBeenCalledTimes(1);
    expect(b.plugin.onUninstall).not.toHaveBeenCalled();
    expect(b.registry.get('test-listener')).toBeUndefined();
  });

  it('rereads every plugin state after the channel reconnects', async () => {
    const prisma = createMockPrismaService();
    const bus = sharedBus();
    const b = instance(prisma, bus);
    // Disabled elsewhere while this instance was not listening:
    prisma.installedPlugin.findUnique.mockResolvedValue(
      makeDbRecord({ enabled: false }),
    );

    bus.reset();
    await flush();

    expect(b.registry.isEnabled('test-listener')).toBe(false);
  });
});
