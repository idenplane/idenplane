/**
 * Vue composables for Idenplane.
 *
 * All composables rely on an `IdenplaneClient` injected by `IdenplanePlugin` or
 * provided manually via `AuthProvider.vue`.
 */

import { inject, ref, readonly, onMounted, onUnmounted, computed } from 'vue';
import type { Ref, ComputedRef } from 'vue';
import type { IdenplaneClient } from 'idenplane-sdk';
import type { UserInfo } from 'idenplane-sdk';
import { IDENPLANE_KEY } from './plugin.js';
import { getInitRecord, getOrStartInit } from './init.js';

// ── Internal helper ──────────────────────────────────────────────

function useClient(): IdenplaneClient {
  const client = inject<IdenplaneClient>(IDENPLANE_KEY);
  if (!client) {
    throw new Error(
      '[idenplane-vue] No IdenplaneClient found. Make sure you installed IdenplanePlugin or wrapped your component with <AuthProvider>.',
    );
  }
  return client;
}

function subscribeToAuthChanges(
  client: IdenplaneClient,
  sync: () => void,
  clear: () => void,
): () => void {
  const unsubscribe = [
    client.on('login', sync),
    client.on('logout', clear),
    client.on('ready', sync),
    client.on('tokenRefresh', sync),
  ];
  return () => unsubscribe.forEach((stop) => stop());
}

// ── useAuth ───────────────────────────────────────────────────────

/**
 * Options of `login()`: `scope`, `state`, and the authorization request
 * parameters of `idenplane-sdk` 2.1+ (`uiLocales`, `loginHint`, `prompt`,
 * `acrValues`, `idpHint`, `extraParams`).
 */
export type LoginOptions = NonNullable<Parameters<IdenplaneClient['login']>[0]>;

export interface UseAuthReturn {
  /** Whether the user is currently authenticated with a valid token */
  isAuthenticated: Readonly<Ref<boolean>>;
  /** The current user info (from ID token or userinfo endpoint) */
  user: Readonly<Ref<UserInfo | null>>;
  /** Whether the auth client is still initializing */
  isLoading: Readonly<Ref<boolean>>;
  /** Redirect to the Idenplane login page, e.g. `login({ uiLocales: 'ar' })` */
  login: (options?: LoginOptions) => Promise<void>;
  /** Log the user out and clear tokens */
  logout: () => Promise<void>;
  /** Get the current access token string */
  getToken: () => string | null;
  /** Direct access to the underlying IdenplaneClient */
  client: IdenplaneClient;
}

/**
 * Primary auth composable — returns reactive auth state and actions.
 *
 * @example
 * ```vue
 * <script setup>
 * import { useAuth } from 'idenplane-vue';
 * const { isAuthenticated, user, login, logout, isLoading } = useAuth();
 * </script>
 * ```
 */
export function useAuth(): UseAuthReturn {
  const client = useClient();

  const isAuthenticated = ref(client.isAuthenticated());
  const user = ref<UserInfo | null>(client.getUserInfo());
  const isLoading = ref(true);

  const sync = () => {
    isAuthenticated.value = client.isAuthenticated();
    user.value = isAuthenticated.value ? client.getUserInfo() : null;
  };
  const clear = () => {
    isAuthenticated.value = false;
    user.value = null;
  };

  let unsubscribe: (() => void) | undefined;
  onMounted(async () => {
    unsubscribe = subscribeToAuthChanges(client, sync, clear);

    try {
      if (!getInitRecord(client)?.settled) await getOrStartInit(client);
      sync();
    } catch {
      clear();
    } finally {
      isLoading.value = false;
    }
  });

  onUnmounted(() => unsubscribe?.());

  return {
    isAuthenticated: readonly(isAuthenticated),
    user: readonly(user),
    isLoading: readonly(isLoading),
    login: (options) => client.login(options),
    logout: () => client.logout(),
    getToken: () => client.getAccessToken(),
    client,
  };
}

// ── useUser ───────────────────────────────────────────────────────

export interface UseUserReturn {
  user: Readonly<Ref<UserInfo | null>>;
  isLoading: Readonly<Ref<boolean>>;
  /** Re-fetch user info from the userinfo endpoint */
  refresh: () => Promise<void>;
}

/**
 * Composable that returns the current user and a `refresh` helper.
 *
 * @example
 * ```vue
 * <script setup>
 * import { useUser } from 'idenplane-vue';
 * const { user, refresh } = useUser();
 * </script>
 * ```
 */
export function useUser(): UseUserReturn {
  const client = useClient();

  const user = ref<UserInfo | null>(client.getUserInfo());
  const isLoading = ref(false);

  const refresh = async () => {
    const token = client.getAccessToken();
    isLoading.value = true;
    try {
      const refreshedUser = await client.fetchUserInfo();
      if (client.getAccessToken() === token) user.value = refreshedUser;
    } finally {
      isLoading.value = false;
    }
  };

  const unsubscribe = subscribeToAuthChanges(
    client,
    () => {
      user.value = client.isAuthenticated() ? client.getUserInfo() : null;
    },
    () => {
      user.value = null;
    },
  );
  onUnmounted(unsubscribe);

  return {
    user: readonly(user),
    isLoading: readonly(isLoading),
    refresh,
  };
}

// ── usePermissions ────────────────────────────────────────────────

export type HasAnyRole = (roles: string[]) => boolean;
export type HasAllRoles = (roles: string[]) => boolean;

export interface UsePermissionsReturn {
  /** Check if the user has a specific realm role */
  hasRole: (role: string) => boolean;
  /** Check if the user has at least one of the given realm roles */
  hasAnyRole: HasAnyRole;
  /** Check if the authenticated user has every given realm role */
  hasAllRoles: HasAllRoles;
  /** Check if the user has a specific permission (realm or client role) */
  hasPermission: (permission: string) => boolean;
  /** All realm roles for the current user */
  roles: ComputedRef<string[]>;
}

/**
 * Composable for permission and role checks.
 *
 * @example
 * ```vue
 * <script setup>
 * import { usePermissions } from 'idenplane-vue';
 * const { hasRole, hasPermission, roles } = usePermissions();
 * </script>
 * ```
 */
export function usePermissions(): UsePermissionsReturn {
  const client = useClient();
  const authenticated = ref(client.isAuthenticated());

  const unsub = client.on('login', () => {
    authenticated.value = true;
  });
  const unsubLogout = client.on('logout', () => {
    authenticated.value = false;
  });
  onUnmounted(() => {
    unsub();
    unsubLogout();
  });

  const roles = computed(() =>
    authenticated.value ? client.getRealmRoles() : [],
  );
  const hasRole = (role: string) => authenticated.value && client.hasRealmRole(role);

  return {
    hasRole,
    hasAnyRole: (roles) => roles.some(hasRole),
    hasAllRoles: (roles) => authenticated.value && roles.every(hasRole),
    hasPermission: (permission) =>
      authenticated.value ? client.hasPermission(permission) : false,
    roles,
  };
}
