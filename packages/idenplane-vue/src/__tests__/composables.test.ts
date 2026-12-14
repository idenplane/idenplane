import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { computed, defineComponent, provide, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { IDENPLANE_KEY, IdenplanePlugin } from '../plugin.js';
import { useAuth, useUser, usePermissions } from '../composables.js';

// ── Fake IdenplaneClient ─────────────────────────────────────────────

function buildClient(o: {
  authenticated?: boolean;
  user?: { sub: string; name: string; email: string } | null;
  roles?: string[];
  initResult?: boolean;
} = {}) {
  const authenticated = o.authenticated ?? false;
  const user = o.user ?? null;
  const roles = o.roles ?? [];

  const handlers: Record<string, Array<(data?: unknown) => void>> = {};

  const client = {
    isAuthenticated: vi.fn(() => authenticated),
    getUserInfo: vi.fn(() => user),
    getAccessToken: vi.fn(() => (authenticated ? 'tok' : null)),
    getRealmRoles: vi.fn(() => roles),
    hasRealmRole: vi.fn((role: string) => roles.includes(role)),
    hasPermission: vi.fn((perm: string) => roles.includes(perm)),
    fetchUserInfo: vi.fn(async () => user),
    login: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    init: vi.fn(async () => o.initResult ?? false),
    handleCallback: vi.fn(async () => false),
    on: vi.fn((event: string, handler: (data?: unknown) => void) => {
      if (!handlers[event]) handlers[event] = [];
      handlers[event].push(handler);
      return vi.fn(() => {
        handlers[event] = handlers[event].filter((h) => h !== handler);
      });
    }),
    emit: (event: string, data?: unknown) => {
      handlers[event]?.forEach((h) => h(data));
    },
  };
  return client;
}

// ── Test wrapper ──────────────────────────────────────────────────

function withProvider(client: ReturnType<typeof buildClient>, setupFn: () => unknown) {
  let result: unknown;
  const Inner = defineComponent({
    setup() {
      result = setupFn();
      return () => h('div');
    },
  });

  const Wrapper = defineComponent({
    setup() {
      provide(IDENPLANE_KEY, client as never);
      return () => h(Inner);
    },
  });

  mount(Wrapper);
  return result;
}

// ── useAuth ───────────────────────────────────────────────────────

describe('useAuth', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { location: { href: 'http://localhost/' } });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('throws when used outside AuthProvider', () => {
    const Bad = defineComponent({
      setup() {
        expect(() => useAuth()).toThrow(/No IdenplaneClient found/);
        return () => h('div');
      },
    });
    mount(Bad);
  });

  it('returns isAuthenticated as false when client says so', () => {
    const client = buildClient({ authenticated: false });
    const auth = withProvider(client, () => useAuth()) as ReturnType<typeof useAuth>;
    expect(auth.isAuthenticated.value).toBe(false);
  });

  it('exposes login, logout, getToken helpers', () => {
    const client = buildClient();
    const auth = withProvider(client, () => useAuth()) as ReturnType<typeof useAuth>;
    expect(typeof auth.login).toBe('function');
    expect(typeof auth.logout).toBe('function');
    expect(typeof auth.getToken).toBe('function');
  });

  it('calls client.login when login() is invoked', async () => {
    const client = buildClient();
    const auth = withProvider(client, () => useAuth()) as ReturnType<typeof useAuth>;
    await auth.login({ scope: ['openid'] });
    expect(client.login).toHaveBeenCalledWith({ scope: ['openid'] });
  });

  it('passes the authorization request options to client.login', async () => {
    const client = buildClient();
    const auth = withProvider(client, () => useAuth()) as ReturnType<typeof useAuth>;
    const options = {
      uiLocales: ['ar', 'en'],
      loginHint: 'alice@example.com',
      prompt: 'login',
      acrValues: 'mfa',
      idpHint: 'google',
      extraParams: { max_age: '300' },
    };
    await auth.login(options);
    expect(client.login).toHaveBeenCalledWith(options);
  });

  it('calls client.logout when logout() is invoked', async () => {
    const client = buildClient();
    const auth = withProvider(client, () => useAuth()) as ReturnType<typeof useAuth>;
    await auth.logout();
    expect(client.logout).toHaveBeenCalled();
  });

  it('keeps auth state in sync with the client after a false init result', async () => {
    const client = buildClient();
    const auth = withProvider(client, () => useAuth()) as ReturnType<typeof useAuth>;
    const alice = { sub: 'u1', name: 'Alice', email: 'alice@example.com' };

    client.isAuthenticated.mockReturnValue(true);
    client.getUserInfo.mockReturnValue(alice);
    client.emit('login');
    await flushPromises();
    expect(auth.isLoading.value).toBe(false);
    expect(auth.isAuthenticated.value).toBe(true);
    expect(auth.user.value).toEqual(alice);

    client.isAuthenticated.mockReturnValue(false);
    client.emit('logout');
    expect(auth.isAuthenticated.value).toBe(false);
    expect(auth.user.value).toBeNull();

    client.isAuthenticated.mockReturnValue(true);
    client.emit('ready', true);
    expect(auth.isAuthenticated.value).toBe(true);
    expect(auth.user.value).toEqual(alice);

    client.isAuthenticated.mockReturnValue(false);
    client.emit('ready', false);
    expect(auth.isAuthenticated.value).toBe(false);
    expect(auth.user.value).toBeNull();

    client.isAuthenticated.mockReturnValue(true);
    client.emit('tokenRefresh');
    expect(auth.isAuthenticated.value).toBe(true);
    expect(auth.user.value).toEqual(alice);
  });

  it('stays loading during the callback exchange, including when ready(false) fires', async () => {
    vi.stubGlobal('window', { location: { href: 'http://localhost/callback?code=c&state=s' } });
    const client = buildClient();
    let finish!: (success: boolean) => void;
    client.handleCallback.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const Probe = defineComponent({
      setup() {
        const { isAuthenticated, isLoading } = useAuth();
        return () => h('p', isLoading.value ? 'loading' : isAuthenticated.value ? 'signed in' : 'signed out');
      },
    });
    const view = mount(Probe, { global: { plugins: [[IdenplanePlugin, { client: client as never }]] } });
    try {
      client.emit('ready', false);
      await flushPromises();
      expect(view.text()).toBe('loading');
      expect(client.init).not.toHaveBeenCalled();
      expect(client.handleCallback).toHaveBeenCalledOnce();

      client.isAuthenticated.mockReturnValue(true);
      finish(true);
      await flushPromises();
      expect(view.text()).toBe('signed in');

      client.isAuthenticated.mockReturnValue(false);
      client.emit('logout', 'session-expired');
      await flushPromises();
      expect(view.text()).toBe('signed out');
    } finally {
      view.unmount();
    }
  });

  it.each(['code only', 'exchange returns false', 'exchange rejects', 'initialization rejects'])('settles loading when %s', async (scenario) => {
    const query = scenario === 'code only' ? 'code=unrelated' : 'code=c&state=s';
    vi.stubGlobal('window', { location: { href: `http://localhost/callback?${query}` } });
    const client = buildClient();
    const rejectsInit = scenario === 'initialization rejects';
    if (rejectsInit) {
      client.init.mockRejectedValue(new Error('discovery failed'));
    } else {
      client.init.mockImplementation(async () => {
        client.isAuthenticated.mockReturnValue(true);
        return true;
      });
    }
    if (scenario === 'exchange rejects') client.handleCallback.mockRejectedValue(new Error('exchange failed'));

    const auth = withProvider(client, () => useAuth()) as ReturnType<typeof useAuth>;
    await flushPromises();
    expect(client.handleCallback).toHaveBeenCalledTimes(scenario === 'code only' ? 0 : 1);
    expect(client.init).toHaveBeenCalledOnce();
    expect(auth.isAuthenticated.value).toBe(!rejectsInit);
    expect(auth.isLoading.value).toBe(false);
  });
});

// ── useUser ───────────────────────────────────────────────────────

describe('useUser', () => {
  it('returns user from client.getUserInfo()', () => {
    const client = buildClient({
      user: { sub: 'u1', name: 'Alice', email: 'alice@example.com' },
    });
    const result = withProvider(client, () => useUser()) as ReturnType<typeof useUser>;
    expect(result.user.value?.name).toBe('Alice');
  });

  it('refresh calls fetchUserInfo and updates user ref', async () => {
    const client = buildClient({
      user: { sub: 'u1', name: 'Alice', email: 'alice@example.com' },
    });
    const result = withProvider(client, () => useUser()) as ReturnType<typeof useUser>;
    await result.refresh();
    expect(client.fetchUserInfo).toHaveBeenCalled();
  });

  it('keeps the user cleared when a refresh finishes after sign-out', async () => {
    const alice = { sub: 'u1', name: 'Alice', email: 'alice@example.com' };
    const client = buildClient({ authenticated: true, user: alice });
    const result = withProvider(client, () => useUser()) as ReturnType<typeof useUser>;
    const refresh = result.refresh();

    client.getAccessToken.mockReturnValue(null);
    client.emit('logout');
    await refresh;

    expect(result.user.value).toBeNull();
  });

  it('updates the mounted user on auth events and unsubscribes on unmount', () => {
    const client = buildClient();
    const alice = { sub: 'u1', name: 'Alice', email: 'alice@example.com' };
    let result!: ReturnType<typeof useUser>;
    const Probe = defineComponent({
      setup() {
        result = useUser();
        return () => h('div');
      },
    });
    const view = mount(Probe, { global: { provide: { [IDENPLANE_KEY]: client } } });
    try {
      expect(result.user.value).toBeNull();

      client.isAuthenticated.mockReturnValue(true);
      client.getUserInfo.mockReturnValue(alice);
      client.emit('login');
      expect(result.user.value).toEqual(alice);

      client.getUserInfo.mockReturnValue({ ...alice, name: 'Alice Smith' });
      client.emit('tokenRefresh');
      expect(result.user.value?.name).toBe('Alice Smith');

      client.isAuthenticated.mockReturnValue(false);
      client.emit('logout');
      expect(result.user.value).toBeNull();

      client.isAuthenticated.mockReturnValue(true);
      client.emit('ready', true);
      expect(result.user.value?.name).toBe('Alice Smith');
    } finally {
      view.unmount();
    }
    for (const { value: unsubscribe } of client.on.mock.results) {
      expect(unsubscribe).toHaveBeenCalledOnce();
    }
  });
});

// ── usePermissions ────────────────────────────────────────────────

describe('usePermissions', () => {
  it('hasRole returns false when not authenticated', () => {
    const client = buildClient({ authenticated: false, roles: [] });
    const perms = withProvider(client, () => usePermissions()) as ReturnType<typeof usePermissions>;
    expect(perms.hasRole('admin')).toBe(false);
  });

  it('hasRole returns true when client has the role', () => {
    const client = buildClient({ authenticated: true, roles: ['admin'] });
    const perms = withProvider(client, () => usePermissions()) as ReturnType<typeof usePermissions>;
    expect(perms.hasRole('admin')).toBe(true);
  });

  it('hasPermission delegates to client.hasPermission()', () => {
    const client = buildClient({ authenticated: true, roles: ['read:data'] });
    const perms = withProvider(client, () => usePermissions()) as ReturnType<typeof usePermissions>;
    expect(perms.hasPermission('read:data')).toBe(true);
  });

  it('checks any or all realm roles reactively as the user signs in and out', () => {
    const client = buildClient({ roles: ['admin', 'editor'] });
    const perms = withProvider(client, () => usePermissions()) as ReturnType<typeof usePermissions>;
    const canEdit = computed(() => perms.hasAnyRole(['missing', 'editor']));
    const canManage = computed(() => perms.hasAllRoles(['admin', 'editor']));

    expect(canEdit.value).toBe(false);
    expect(canManage.value).toBe(false);

    client.isAuthenticated.mockReturnValue(true);
    client.emit('login');
    expect(canEdit.value).toBe(true);
    expect(canManage.value).toBe(true);
    expect(perms.hasAnyRole(['missing'])).toBe(false);
    expect(perms.hasAllRoles(['admin', 'missing'])).toBe(false);

    client.isAuthenticated.mockReturnValue(false);
    client.emit('logout');
    expect(canEdit.value).toBe(false);
    expect(canManage.value).toBe(false);
  });

  it('roles computed ref returns an array', () => {
    const client = buildClient({ authenticated: true, roles: ['user', 'editor'] });
    const perms = withProvider(client, () => usePermissions()) as ReturnType<typeof usePermissions>;
    expect(Array.isArray(perms.roles.value)).toBe(true);
  });
});
