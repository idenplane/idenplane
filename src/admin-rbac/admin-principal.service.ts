import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AdminRealmLookup } from '../common/decorators/admin-access.decorator.js';
import type { ApiKeyScope } from './admin-permissions.js';
import {
  isAdminRole,
  MASTER_REALM,
  SUPER_ADMIN,
  type AdminDelegation,
  type AdminPrincipal,
  type ResolvedRealm,
} from './admin-access-policy.js';

/** What AdminApiKeyGuard put on the request. */
export interface AuthenticatedAdmin {
  userId: string;
  roles: string[];
  /** The token's `acr`; absent: password only (or the API key). */
  acr?: string;
  /** The token's RFC 8176 `amr`. */
  amr?: string[];
  /** The token's `auth_time` (seconds): when its factors were checked. */
  authTime?: number;
  /** The user's original admin sign-in time in milliseconds. */
  sessionStartedAt?: number;
  /** Revocation timestamp of the replacement proof after a password change. */
  passwordProofAt?: number;
  /**
   * A scoped admin API key, as authentication just read it from the
   * database. Its `userId` is `api-key:<key id>`.
   */
  apiKey?: ApiKeyScope;
  /** Verified MCP scope and client. The subject is still a master user. */
  delegated?: AdminDelegation;
}

/** Where the admin MFA requirement comes from. */
export type AdminMfaPolicySource = 'environment' | 'setting';

export interface AdminMfaPolicy {
  required: boolean;
  source: AdminMfaPolicySource;
}

/**
 * ADMIN_MFA_REQUIRED: `true` or `false` fixes the requirement; anything
 * else (unset) leaves it to the stored setting.
 */
export function adminMfaRequiredFromEnv(
  value: string | undefined,
): boolean | null {
  const v = value?.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  return null;
}

/** The `sub` of the API key and of sessions minted from it. */
export const API_KEY_SUBJECT_PREFIX = 'api-key:';

/**
 * Builds the authorization view of an authenticated admin, from the
 * database, on every request:
 *
 * - The admin API key (and a session minted from it) is a super-admin,
 *   as long as an API key is still configured.
 * - An admin user gets the admin roles it holds *now* (direct master realm
 *   role mappings, as at login) and its realm assignments. Roles taken away
 *   and assignments removed apply to the very next request, not when the
 *   token expires. A disabled or deleted admin gets no role at all.
 */
@Injectable()
export class AdminPrincipalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async load(admin: AuthenticatedAdmin): Promise<AdminPrincipal> {
    if (admin.apiKey) {
      // A scoped key: no role, only its permissions and realms.
      return {
        kind: 'api-key',
        userId: admin.userId,
        username: null,
        roles: [],
        realmIds: admin.apiKey.realmIds,
        apiKey: admin.apiKey,
      };
    }
    if (!admin.delegated && admin.userId.startsWith(API_KEY_SUBJECT_PREFIX)) {
      const configured = !!this.config.get<string>('ADMIN_API_KEY');
      return {
        kind: 'api-key',
        userId: admin.userId,
        username: null,
        roles: configured ? [SUPER_ADMIN] : [],
        realmIds: new Set(),
      };
    }

    const user = await this.prisma.user.findFirst({
      where: { id: admin.userId, realm: { name: MASTER_REALM } },
      select: {
        id: true,
        username: true,
        enabled: true,
        realmId: true,
        userRoles: {
          select: {
            role: { select: { name: true, realmId: true, clientId: true } },
          },
        },
        adminRealmAssignments: {
          select: { realmId: true, realm: { select: { name: true } } },
        },
        // Console second factors: a verified TOTP or any passkey.
        userCredentials: {
          where: { type: 'totp', verified: true },
          select: { id: true },
        },
        webAuthnCredentials: { select: { id: true }, take: 1 },
      },
    });

    if (!user || !user.enabled) {
      return {
        kind: 'user',
        ...(admin.delegated && { delegated: admin.delegated }),
        userId: admin.userId,
        username: user?.username ?? null,
        roles: [],
        realmIds: new Set(),
      };
    }

    const roles = new Set<string>();
    for (const { role } of user.userRoles) {
      // Realm roles of the master realm only, as login reads them.
      if (role.realmId === user.realmId && role.clientId === null) {
        if (isAdminRole(role.name)) roles.add(role.name);
      }
    }

    return {
      kind: 'user',
      ...(admin.delegated && { delegated: admin.delegated }),
      userId: user.id,
      username: user.username,
      roles: [...roles].filter(isAdminRole),
      realmIds: new Set(
        user.adminRealmAssignments
          .filter((a) => a.realm.name !== MASTER_REALM)
          .map((a) => a.realmId),
      ),
      mfaEnrolled:
        user.userCredentials.length > 0 || user.webAuthnCredentials.length > 0,
    };
  }

  /**
   * Whether every admin must have a console second factor: ADMIN_MFA_REQUIRED
   * when set to true or false, else the stored setting. No stored row (an
   * upgraded install) means not required.
   */
  async adminMfaPolicy(): Promise<AdminMfaPolicy> {
    const fromEnv = adminMfaRequiredFromEnv(
      this.config.get<string>('ADMIN_MFA_REQUIRED'),
    );
    if (fromEnv !== null) return { required: fromEnv, source: 'environment' };
    const row = await this.prisma.adminSecurityPolicy.findUnique({
      where: { id: 1 },
      select: { mfaRequired: true },
    });
    return { required: row?.mfaRequired ?? false, source: 'setting' };
  }

  /**
   * The realm a route parameter names, read the way its handler reads it.
   * `{ id: null }` when there is no such realm.
   */
  async resolveRealm(
    value: string,
    lookup: AdminRealmLookup,
  ): Promise<ResolvedRealm> {
    if (lookup === 'id-or-name') {
      const byId = await this.prisma.realm.findUnique({
        where: { id: value },
        select: { id: true, name: true },
      });
      if (byId) return byId;
    }
    const byName = await this.prisma.realm.findUnique({
      where: { name: value },
      select: { id: true, name: true },
    });
    return byName ?? { id: null, name: null };
  }

  /** Realm names for ids, for the who-am-I answer. */
  async realmNames(ids: Iterable<string>): Promise<string[]> {
    const list = [...ids];
    if (list.length === 0) return [];
    const realms = await this.prisma.realm.findMany({
      where: { id: { in: list } },
      select: { name: true },
      orderBy: { name: 'asc' },
    });
    return realms.map((r) => r.name);
  }
}
