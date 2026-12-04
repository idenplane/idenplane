import {
  AUTH_PROVIDER_TIMEOUT_MS,
  MAX_AUTH_PROVIDER_FIELDS,
  PluginManagerService,
  authProviderFields,
} from './plugin-manager.service.js';
import { PluginRegistry } from './plugin-registry.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { AuthProviderPlugin } from './plugin.interface.js';

const makeAuthProvider = (
  over: Partial<AuthProviderPlugin> = {},
): AuthProviderPlugin => ({
  name: 'hardware-token',
  version: '1.0.0',
  type: 'auth-provider',
  fields: [{ name: 'code', label: 'Token code' }],
  authenticate: jest
    .fn()
    .mockResolvedValue({ success: true, userId: 'u-alice' }),
  ...over,
});

const request = {
  realmId: 'realm-1',
  realmName: 'acme',
  user: null,
  ipAddress: '203.0.113.9',
};

describe('PluginManagerService: auth-provider plugins', () => {
  let service: PluginManagerService;
  let prisma: MockPrismaService;
  let registry: PluginRegistry;

  beforeEach(() => {
    prisma = createMockPrismaService();
    registry = new PluginRegistry();
    service = new PluginManagerService(prisma as any, {} as any, registry, {
      onMessage: jest.fn(),
      onReset: jest.fn(),
      publish: jest.fn(),
    } as any);
    prisma.installedPlugin.findUnique.mockResolvedValue({
      name: 'hardware-token',
      type: 'auth-provider',
      enabled: true,
      config: { apiUrl: 'https://tokens.example.com' },
    });
  });

  afterEach(() => jest.useRealTimers());

  it('finds only an enabled plugin of the auth-provider type', () => {
    const plugin = makeAuthProvider();
    registry.register(plugin, false);
    expect(service.getAuthProvider('hardware-token')).toBeNull();
    registry.setEnabled('hardware-token', true);
    expect(service.getAuthProvider('hardware-token')).toBe(plugin);
    expect(service.getAuthProvider('missing')).toBeNull();
    registry.register(
      {
        name: 'listener',
        version: '1',
        type: 'event-listener',
        subscribedEvents: [],
        onEvent: jest.fn(),
      } as never,
      true,
    );
    expect(service.getAuthProvider('listener')).toBeNull();
  });

  it('passes only the declared fields, the realm and a frozen request with the config', async () => {
    const plugin = makeAuthProvider();
    registry.register(plugin, true);
    const result = await service.authenticateWithProvider(
      'hardware-token',
      { code: '123456', password: 'not declared' },
      request,
    );
    expect(result).toEqual({ success: true, userId: 'u-alice', locked: false });
    const [fields, realm, req] = (plugin.authenticate as jest.Mock).mock
      .calls[0] as [Record<string, string>, string, Record<string, unknown>];
    expect({ ...fields }).toEqual({ code: '123456' });
    expect(realm).toBe('acme');
    expect(req).toMatchObject({
      ...request,
      config: { apiUrl: 'https://tokens.example.com' },
    });
    expect(Object.isFrozen(req)).toBe(true);
  });

  it('fails closed when the plugin is disabled here or in the database', async () => {
    registry.register(makeAuthProvider(), false);
    await expect(
      service.authenticateWithProvider('hardware-token', {}, request),
    ).rejects.toThrow(/not enabled/);

    registry.setEnabled('hardware-token', true);
    prisma.installedPlugin.findUnique.mockResolvedValue({ enabled: false });
    await expect(
      service.authenticateWithProvider('hardware-token', {}, request),
    ).rejects.toThrow(/not enabled/);
  });

  it('fails closed on a throw, a malformed answer or success without an account', async () => {
    const plugin = makeAuthProvider();
    registry.register(plugin, true);
    const authenticate = plugin.authenticate as jest.Mock;

    authenticate.mockRejectedValueOnce(new Error('token server down'));
    await expect(
      service.authenticateWithProvider('hardware-token', {}, request),
    ).rejects.toThrow('token server down');

    authenticate.mockResolvedValueOnce('yes');
    await expect(
      service.authenticateWithProvider('hardware-token', {}, request),
    ).rejects.toThrow(/not an AuthResult/);

    authenticate.mockResolvedValueOnce({ success: true });
    await expect(
      service.authenticateWithProvider('hardware-token', {}, request),
    ).rejects.toThrow(/without a userId/);
  });

  it('fails closed when the plugin does not answer in time', async () => {
    jest.useFakeTimers();
    const plugin = makeAuthProvider({
      authenticate: jest.fn(() => new Promise<never>(() => {})),
    });
    registry.register(plugin, true);
    const pending = service.authenticateWithProvider(
      'hardware-token',
      {},
      request,
    );
    const assertion = expect(pending).rejects.toThrow(/did not answer/);
    await jest.advanceTimersByTimeAsync(AUTH_PROVIDER_TIMEOUT_MS + 1);
    await assertion;
  });

  it('reports a refusal, and a locked one', async () => {
    const plugin = makeAuthProvider();
    registry.register(plugin, true);
    (plugin.authenticate as jest.Mock).mockResolvedValueOnce({
      success: false,
      error: 'wrong code',
      userId: 'ignored',
    });
    expect(
      await service.authenticateWithProvider('hardware-token', {}, request),
    ).toEqual({ success: false, error: 'wrong code', locked: false });

    (plugin.authenticate as jest.Mock).mockResolvedValueOnce({
      success: false,
      locked: true,
    });
    expect(
      await service.authenticateWithProvider('hardware-token', {}, request),
    ).toEqual({ success: false, locked: true });
  });
});

describe('authProviderFields', () => {
  it('keeps well-formed fields, once each', () => {
    expect(
      authProviderFields({
        fields: [
          { name: 'code', label: 'Code', autocomplete: 'one-time-code' },
          { name: 'pin', label: 'PIN', type: 'password' },
          { name: 'code', label: 'Again' },
          { name: '1bad', label: 'Bad name' },
          { name: 'x" onfocus="y', label: 'Injected' },
          { name: 'odd', label: '', type: 'hidden' as never },
          { name: 'ac', label: 'AC', autocomplete: '"><script>' },
        ],
      }),
    ).toEqual([
      {
        name: 'code',
        label: 'Code',
        type: 'text',
        autocomplete: 'one-time-code',
      },
      { name: 'pin', label: 'PIN', type: 'password' },
      { name: 'odd', label: 'odd', type: 'text' },
      { name: 'ac', label: 'AC', type: 'text' },
    ]);
  });

  it('shows one code field when the plugin declares none (or none usable)', () => {
    for (const fields of [undefined, [], [{ name: '' }], 'code']) {
      expect(authProviderFields({ fields: fields as never })).toEqual([
        {
          name: 'code',
          label: 'Code',
          type: 'text',
          autocomplete: 'one-time-code',
        },
      ]);
    }
  });

  it(`shows at most ${MAX_AUTH_PROVIDER_FIELDS} fields`, () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      name: `f${i}`,
      label: `F${i}`,
    }));
    expect(authProviderFields({ fields: many })).toHaveLength(
      MAX_AUTH_PROVIDER_FIELDS,
    );
  });
});
