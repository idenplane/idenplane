import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { EventsService } from '../events/events.service.js';
import { OperationType, ResourceType } from '../events/event-types.js';
import type { OperationTypeValue } from '../events/event-types.js';
import { ipInRanges, isIpRange } from '../service-accounts/api-key-access.js';
import { normalizeIp } from '../mtls/cidr.js';
import {
  ADMIN_PERMISSIONS,
  holdsPermission,
  isAdminPermission,
  type AdminPermission,
  type AdminPermissionResource,
  type ApiKeyScope,
} from '../admin-rbac/admin-permissions.js';
import type { AdminAccess } from '../admin-rbac/admin-access-policy.js';

/** Every scoped key starts with this, so the guard knows what it holds. */
export const SCOPED_KEY_PREFIX = 'iak_';

const MASTER_REALM = 'master';
const PREFIX_HEX = 12;
const SECRET_HEX = 64;

/** `iak_<12 hex>_<64 hex>` → its parts; null for anything else. */
export function parseScopedKey(
  raw: string,
): { prefix: string; secret: string } | null {
  if (!raw.startsWith(SCOPED_KEY_PREFIX)) return null;
  const rest = raw.slice(SCOPED_KEY_PREFIX.length);
  const sep = rest.indexOf('_');
  if (sep !== PREFIX_HEX || rest.length !== PREFIX_HEX + 1 + SECRET_HEX) {
    return null;
  }
  const prefix = rest.slice(0, sep);
  const secret = rest.slice(sep + 1);
  const hex = (s: string) =>
    [...s].every((c) => '0123456789abcdef'.includes(c));
  return hex(prefix) && hex(secret) ? { prefix, secret } : null;
}

/** Who acts on the keys API. `apiKey` is set when a scoped key does. */
export interface KeyActor {
  userId: string;
  ipAddress?: string;
  apiKey?: ApiKeyScope;
}

export interface CreateAdminApiKeyInput {
  name: string;
  permissions: string[];
  allRealms?: boolean;
  /** Realm names, when not all realms. */
  realms?: string[];
  expiresAt?: string;
  allowedIps?: string[];
}

export type AdminApiKeyStatus = 'active' | 'expired' | 'revoked';

/** A key as the API shows it: never the key or its hash. */
export interface AdminApiKeyView {
  id: string;
  name: string;
  /** The public start of the key, to recognise it (`iak_<prefix>_…`). */
  keyPrefix: string;
  permissions: AdminPermission[];
  allRealms: boolean;
  /** Realm names (realms deleted since are left out). */
  realms: string[];
  allowedIps: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  createdBy: string;
  revokedAt: string | null;
  status: AdminApiKeyStatus;
}

export type KeyRefusal = 'invalid' | 'revoked' | 'expired' | 'ip_not_allowed';

export type KeyAuthentication =
  | { ok: true; scope: ApiKeyScope }
  | { ok: false; reason: KeyRefusal; scope?: ApiKeyScope };

interface KeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  permissions: string[];
  allRealms: boolean;
  realmIds: string[];
  allowedIps: string[];
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdBy: string;
  createdAt: Date;
  revokedAt: Date | null;
}

/** How often the last-used time is written, at most (per key). */
const LAST_USED_RESOLUTION_MS = 60_000;
/** A refused use of one key for one reason is recorded once per window. */
const DENIAL_AUDIT_WINDOW_MS = 60_000;

export function scopeOf(row: KeyRow): ApiKeyScope {
  return {
    id: row.id,
    name: row.name,
    permissions: new Set(row.permissions.filter(isAdminPermission)),
    allRealms: row.allRealms,
    realmIds: new Set(row.realmIds),
    allowedIps: row.allowedIps,
    expiresAt: row.expiresAt,
  };
}

/**
 * Whether `actor` has at least the power of a key with these permissions
 * and realms: every permission (`:write` includes `:read`) and every realm.
 */
export function withinPower(
  actor: ApiKeyScope,
  target: {
    permissions: Iterable<string>;
    allRealms: boolean;
    realmIds: Iterable<string>;
  },
): boolean {
  for (const p of target.permissions) {
    if (!isAdminPermission(p)) return false;
    const [resource, access] = p.split(':') as [
      AdminPermissionResource,
      AdminAccess,
    ];
    if (!holdsPermission(actor.permissions, resource, access)) return false;
  }
  if (actor.allRealms) return true;
  if (target.allRealms) return false;
  for (const id of target.realmIds) {
    if (!actor.realmIds.has(id)) return false;
  }
  return true;
}

/**
 * Scoped admin API keys (docs/docs/security/scoped-admin-api-keys.md):
 * created, listed and revoked through /admin/api-keys, and checked by
 * AdminApiKeyGuard on every request that presents one.
 */
@Injectable()
export class AdminApiKeysService {
  private readonly logger = new Logger(AdminApiKeysService.name);
  private readonly recentDenials = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly events: EventsService,
  ) {}

  // ── Authentication ──────────────────────────────────────────────────

  /**
   * Checks a presented key: known, not revoked, not expired, and used from
   * an allowed address. Records the last use (at most once a minute).
   */
  async authenticate(
    raw: string,
    ip: string | undefined,
  ): Promise<KeyAuthentication> {
    const parts = parseScopedKey(raw);
    if (!parts) return { ok: false, reason: 'invalid' };
    const row: KeyRow | null = await this.prisma.adminApiKey.findUnique({
      where: { keyPrefix: parts.prefix },
    });
    if (!row) return { ok: false, reason: 'invalid' };
    const { valid } = await this.crypto.verifySecret(row.keyHash, parts.secret);
    if (!valid) return { ok: false, reason: 'invalid' };

    const scope = scopeOf(row);
    if (row.revokedAt) return { ok: false, reason: 'revoked', scope };
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
      return { ok: false, reason: 'expired', scope };
    }
    if (row.allowedIps.length > 0 && !ipInRanges(ip, row.allowedIps)) {
      return { ok: false, reason: 'ip_not_allowed', scope };
    }

    const now = new Date();
    if (
      !row.lastUsedAt ||
      now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS
    ) {
      void this.prisma.adminApiKey
        .update({ where: { id: row.id }, data: { lastUsedAt: now } })
        .catch((err: unknown) =>
          this.logger.warn(
            `Could not record the last use of admin API key ${row.id}: ${(err as Error).message}`,
          ),
        );
    }
    return { ok: true, scope };
  }

  /**
   * Records a refused use of a scoped key: refused at authentication
   * (revoked, expired, address) or by its permissions. The same key and
   * reason is recorded once a minute at most, so a looping client cannot
   * flood the audit log.
   */
  async recordDenied(
    key: ApiKeyScope,
    detail: {
      reason: string;
      method?: string;
      path?: string;
      permission?: string;
      ipAddress?: string;
    },
  ): Promise<void> {
    const now = Date.now();
    const dedupe = `${key.id}|${detail.reason}|${detail.method ?? ''} ${detail.path ?? ''}`;
    const last = this.recentDenials.get(dedupe);
    if (last !== undefined && now - last < DENIAL_AUDIT_WINDOW_MS) return;
    this.recentDenials.set(dedupe, now);
    if (this.recentDenials.size > 10_000) {
      for (const [k, at] of this.recentDenials) {
        if (now - at >= DENIAL_AUDIT_WINDOW_MS) this.recentDenials.delete(k);
      }
    }
    this.logger.warn(
      `Admin API key ${key.id} (${key.name}) refused: ${detail.reason}`,
    );
    await this.audit(
      { userId: `api-key:${key.id}`, ipAddress: detail.ipAddress },
      OperationType.UPDATE,
      key.id,
      {
        action: 'use-denied',
        name: key.name,
        reason: detail.reason,
        ...(detail.method ? { method: detail.method } : {}),
        ...(detail.path ? { path: detail.path } : {}),
        ...(detail.permission ? { permission: detail.permission } : {}),
      },
    );
  }

  // ── Management ──────────────────────────────────────────────────────

  async list(actor: KeyActor): Promise<AdminApiKeyView[]> {
    const rows: KeyRow[] = await this.prisma.adminApiKey.findMany({
      orderBy: { createdAt: 'desc' },
    });
    const visible = actor.apiKey
      ? rows.filter((r) => withinPower(actor.apiKey as ApiKeyScope, r))
      : rows;
    const names = await this.realmNames(visible.flatMap((r) => r.realmIds));
    return visible.map((r) => this.view(r, names));
  }

  /**
   * Creates a key and returns it once, with its plain value. A scoped key
   * creating a key can only give it at most its own power: its permissions,
   * its realms, its expiry and its addresses.
   */
  async create(
    input: CreateAdminApiKeyInput,
    actor: KeyActor,
  ): Promise<AdminApiKeyView & { key: string }> {
    const name = input.name.trim();
    if (name.length === 0) throw new BadRequestException('A name is required');

    const permissions = [...new Set(input.permissions)];
    const unknown = permissions.filter((p) => !isAdminPermission(p));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Unknown permission(s). Known: ${ADMIN_PERMISSIONS.join(', ')}`,
      );
    }
    if (permissions.length === 0) {
      throw new BadRequestException('Choose at least one permission');
    }

    const allRealms = input.allRealms === true;
    const realmNames = [...new Set(input.realms ?? [])];
    if (allRealms && realmNames.length > 0) {
      throw new BadRequestException(
        'Give either allRealms or a list of realms, not both',
      );
    }
    if (!allRealms && realmNames.length === 0) {
      throw new BadRequestException('Choose at least one realm, or all realms');
    }
    if (realmNames.includes(MASTER_REALM)) {
      throw new BadRequestException(
        'The master realm holds the admin accounts: only a key for all realms reaches it',
      );
    }
    const realms = await this.prisma.realm.findMany({
      where: { name: { in: realmNames } },
      select: { id: true, name: true },
    });
    if (realms.length !== realmNames.length) {
      throw new BadRequestException('Unknown realm(s)');
    }
    const realmIds = realms.map((r) => r.id);

    let expiresAt: Date | null = null;
    if (input.expiresAt !== undefined) {
      expiresAt = new Date(input.expiresAt);
      if (Number.isNaN(expiresAt.getTime())) {
        throw new BadRequestException('expiresAt is not a date');
      }
      if (expiresAt.getTime() <= Date.now()) {
        throw new BadRequestException('expiresAt must be in the future');
      }
    }

    let allowedIps = [
      ...new Set((input.allowedIps ?? []).map((ip) => normalizeIp(ip))),
    ];
    if (!allowedIps.every((ip) => isIpRange(ip))) {
      throw new BadRequestException(
        'allowedIps: not an IPv4 or IPv6 address or CIDR block (for example 203.0.113.0/24 or 2001:db8::/32)',
      );
    }

    // A scoped key never creates a key with more power than it has.
    const parent = actor.apiKey;
    if (parent) {
      if (!withinPower(parent, { permissions, allRealms, realmIds })) {
        throw new ForbiddenException(
          'A key cannot create a key with permissions or realms it does not have',
        );
      }
      if (parent.expiresAt) {
        if (!expiresAt) expiresAt = parent.expiresAt;
        else if (expiresAt > parent.expiresAt) {
          throw new ForbiddenException(
            'A key cannot create a key that outlives it',
          );
        }
      }
      if (parent.allowedIps.length > 0) {
        const own = new Set(parent.allowedIps.map((ip) => normalizeIp(ip)));
        if (allowedIps.length === 0) allowedIps = [...own];
        else if (!allowedIps.every((ip) => own.has(ip))) {
          throw new ForbiddenException(
            'A key cannot create a key usable from addresses it is not limited to',
          );
        }
      }
    }

    const prefix = randomBytes(PREFIX_HEX / 2).toString('hex');
    const secret = randomBytes(SECRET_HEX / 2).toString('hex');
    const row: KeyRow = await this.prisma.adminApiKey.create({
      data: {
        name,
        keyPrefix: prefix,
        keyHash: await this.crypto.hashSecret(secret),
        permissions: [...permissions].sort(),
        allRealms,
        realmIds,
        allowedIps,
        expiresAt,
        createdBy: actor.userId,
      },
    });

    const names = new Map(realms.map((r) => [r.id, r.name]));
    const view = this.view(row, names);
    await this.audit(actor, OperationType.CREATE, row.id, {
      action: 'create',
      name: view.name,
      permissions: view.permissions,
      allRealms: view.allRealms,
      realms: view.realms,
      allowedIps: view.allowedIps,
      expiresAt: view.expiresAt,
    });
    return { ...view, key: `${SCOPED_KEY_PREFIX}${prefix}_${secret}` };
  }

  /** Revokes a key at once. A scoped key may only revoke keys within its power. */
  async revoke(id: string, actor: KeyActor): Promise<AdminApiKeyView> {
    const row: KeyRow | null = await this.prisma.adminApiKey.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Admin API key not found');
    if (actor.apiKey && !withinPower(actor.apiKey, row)) {
      // Not found rather than forbidden: a scoped key does not see it.
      throw new NotFoundException('Admin API key not found');
    }
    let updated = row;
    if (!row.revokedAt) {
      updated = await this.prisma.adminApiKey.update({
        where: { id },
        data: { revokedAt: new Date(), revokedBy: actor.userId },
      });
      await this.audit(actor, OperationType.DELETE, id, {
        action: 'revoke',
        name: row.name,
      });
    }
    return this.view(updated, await this.realmNames(updated.realmIds));
  }

  /** The realm names of a scope, for who am I. */
  async realmNamesOf(scope: ApiKeyScope): Promise<string[]> {
    const names = await this.realmNames(scope.realmIds);
    return [...names.values()].sort();
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  private async realmNames(
    ids: Iterable<string>,
  ): Promise<Map<string, string>> {
    const list = [...new Set(ids)];
    if (list.length === 0) return new Map();
    const realms = await this.prisma.realm.findMany({
      where: { id: { in: list } },
      select: { id: true, name: true },
    });
    return new Map(realms.map((r) => [r.id, r.name]));
  }

  private view(row: KeyRow, names: Map<string, string>): AdminApiKeyView {
    const now = Date.now();
    const status: AdminApiKeyStatus = row.revokedAt
      ? 'revoked'
      : row.expiresAt && row.expiresAt.getTime() <= now
        ? 'expired'
        : 'active';
    return {
      id: row.id,
      name: row.name,
      keyPrefix: `${SCOPED_KEY_PREFIX}${row.keyPrefix}_`,
      permissions: row.permissions.filter(isAdminPermission).sort(),
      allRealms: row.allRealms,
      realms: row.realmIds
        .map((id) => names.get(id))
        .filter((n): n is string => typeof n === 'string')
        .sort(),
      allowedIps: row.allowedIps,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      status,
    };
  }

  /**
   * An admin event in the master realm, recorded even when admin events are
   * off there. Never the key or its hash.
   */
  private async audit(
    actor: { userId: string; ipAddress?: string },
    operationType: OperationTypeValue,
    keyId: string,
    representation: Record<string, unknown>,
  ): Promise<void> {
    try {
      const master = await this.prisma.realm.findUnique({
        where: { name: MASTER_REALM },
        select: { id: true },
      });
      if (!master) return;
      await this.events.recordAdminEvent({
        realmId: master.id,
        adminUserId: actor.userId,
        operationType,
        resourceType: ResourceType.ADMIN_API_KEY,
        resourcePath: `api-keys/${keyId}`,
        representation,
        ipAddress: actor.ipAddress,
        always: true,
      });
    } catch (err) {
      this.logger.warn(
        `Could not record an admin API key event: ${(err as Error).message}`,
      );
    }
  }
}
