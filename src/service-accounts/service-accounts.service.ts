import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { RedisService } from '../redis/redis.service.js';
import { CreateServiceAccountDto } from './dto/create-service-account.dto.js';
import { UpdateServiceAccountDto } from './dto/update-service-account.dto.js';
import { CreateApiKeyDto } from './dto/create-api-key.dto.js';
import { UpdateApiKeyDto } from './dto/update-api-key.dto.js';
import { ApiKeyRejectedError, ipInRanges } from './api-key-access.js';

const SERVICE_ACCOUNT_SELECT = {
  id: true,
  realmId: true,
  name: true,
  description: true,
  enabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

const API_KEY_SELECT = {
  id: true,
  serviceAccountId: true,
  keyPrefix: true,
  name: true,
  scopes: true,
  expiresAt: true,
  lastUsedAt: true,
  requestCount: true,
  revoked: true,
  revokedAt: true,
  createdAt: true,
  maxRequestsPerDay: true,
  maxRequestsPerMonth: true,
  rateLimitPerMinute: true,
  requireIpRestriction: true,
  allowedIpRanges: true,
} as const;

// Grace period (seconds) during which a rotated-out key keeps working
const ROTATION_GRACE_SECONDS = 3600;

/** The ranges as stored: trimmed, without blanks or repeats. */
function cleanRanges(ranges: readonly string[] | null | undefined): string[] {
  return [
    ...new Set((ranges ?? []).map((r) => r.trim()).filter((r) => r !== '')),
  ];
}

@Injectable()
export class ServiceAccountsService {
  /** API key use counters when Redis is not available: see countUse. */
  private readonly localCounters = new Map<
    string,
    { count: number; expiresAt: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly redis: RedisService,
  ) {}

  // ── Service Account CRUD ───────────────────────────────────────────────────

  async create(realm: Realm, dto: CreateServiceAccountDto) {
    const existing = await this.prisma.serviceAccount.findUnique({
      where: { realmId_name: { realmId: realm.id, name: dto.name } },
    });
    if (existing) {
      throw new ConflictException(
        `Service account '${dto.name}' already exists in realm '${realm.name}'`,
      );
    }

    return this.prisma.serviceAccount.create({
      data: {
        realmId: realm.id,
        name: dto.name,
        description: dto.description,
        enabled: dto.enabled ?? true,
      },
      select: SERVICE_ACCOUNT_SELECT,
    });
  }

  async findAll(realm: Realm) {
    return this.prisma.serviceAccount.findMany({
      where: { realmId: realm.id },
      select: SERVICE_ACCOUNT_SELECT,
      orderBy: { createdAt: 'asc' },
    });
  }

  async findById(realm: Realm, id: string) {
    const sa = await this.prisma.serviceAccount.findFirst({
      where: { id, realmId: realm.id },
      select: SERVICE_ACCOUNT_SELECT,
    });
    if (!sa) {
      throw new NotFoundException(`Service account '${id}' not found`);
    }
    return sa;
  }

  async update(realm: Realm, id: string, dto: UpdateServiceAccountDto) {
    await this.findById(realm, id);

    if (dto.name) {
      const conflict = await this.prisma.serviceAccount.findUnique({
        where: { realmId_name: { realmId: realm.id, name: dto.name } },
      });
      if (conflict && conflict.id !== id) {
        throw new ConflictException(
          `Service account name '${dto.name}' already taken in realm '${realm.name}'`,
        );
      }
    }

    return this.prisma.serviceAccount.update({
      where: { id },
      data: {
        name: dto.name,
        description: dto.description,
        enabled: dto.enabled,
      },
      select: SERVICE_ACCOUNT_SELECT,
    });
  }

  async remove(realm: Realm, id: string) {
    await this.findById(realm, id);
    await this.prisma.serviceAccount.delete({ where: { id } });
  }

  // ── API Key management ─────────────────────────────────────────────────────

  async createApiKey(
    realm: Realm,
    serviceAccountId: string,
    dto: CreateApiKeyDto,
  ) {
    await this.findById(realm, serviceAccountId);

    // Generate a cryptographically random key: prefix (8 hex chars) + full key (64 hex chars)
    const rawKey = this.crypto.generateSecret(32); // 64 hex chars
    const keyPrefix = rawKey.slice(0, 8);
    const keyHash = await this.crypto.hashSecret(rawKey);

    const apiKey = await this.prisma.apiKey.create({
      data: {
        serviceAccountId,
        keyPrefix,
        keyHash,
        name: dto.name,
        scopes: dto.scopes ?? [],
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
        maxRequestsPerDay: dto.maxRequestsPerDay,
        maxRequestsPerMonth: dto.maxRequestsPerMonth,
        rateLimitPerMinute: dto.rateLimitPerMinute,
        requireIpRestriction: dto.requireIpRestriction ?? false,
        allowedIpRanges: cleanRanges(dto.allowedIpRanges),
      },
      select: API_KEY_SELECT,
    });

    return {
      ...apiKey,
      plainKey: rawKey,
      keyWarning: 'Store this key securely. It will not be shown again.',
    };
  }

  /**
   * Changes a key's name and restrictions. A field left out keeps its value;
   * null clears it (a list becomes empty). The secret is unchanged.
   */
  async updateApiKey(
    realm: Realm,
    serviceAccountId: string,
    apiKeyId: string,
    dto: UpdateApiKeyDto,
  ) {
    await this.findById(realm, serviceAccountId);
    const key = await this.prisma.apiKey.findFirst({
      where: { id: apiKeyId, serviceAccountId },
      select: { id: true },
    });
    if (!key) {
      throw new NotFoundException(`API key '${apiKeyId}' not found`);
    }

    return this.prisma.apiKey.update({
      where: { id: apiKeyId },
      data: {
        name: dto.name,
        scopes: dto.scopes === null ? [] : dto.scopes,
        expiresAt:
          dto.expiresAt === undefined
            ? undefined
            : dto.expiresAt === null
              ? null
              : new Date(dto.expiresAt),
        maxRequestsPerDay: dto.maxRequestsPerDay,
        maxRequestsPerMonth: dto.maxRequestsPerMonth,
        rateLimitPerMinute: dto.rateLimitPerMinute,
        requireIpRestriction: dto.requireIpRestriction ?? undefined,
        allowedIpRanges:
          dto.allowedIpRanges === undefined
            ? undefined
            : cleanRanges(dto.allowedIpRanges),
      },
      select: API_KEY_SELECT,
    });
  }

  async listApiKeys(realm: Realm, serviceAccountId: string) {
    await this.findById(realm, serviceAccountId);
    return this.prisma.apiKey.findMany({
      where: { serviceAccountId },
      select: API_KEY_SELECT,
      orderBy: { createdAt: 'asc' },
    });
  }

  async revokeApiKey(realm: Realm, serviceAccountId: string, apiKeyId: string) {
    await this.findById(realm, serviceAccountId);
    const key = await this.prisma.apiKey.findFirst({
      where: { id: apiKeyId, serviceAccountId },
    });
    if (!key) {
      throw new NotFoundException(`API key '${apiKeyId}' not found`);
    }
    if (key.revoked) {
      return { message: 'API key is already revoked' };
    }

    await this.prisma.apiKey.update({
      where: { id: apiKeyId },
      data: { revoked: true, revokedAt: new Date() },
    });

    return { message: 'API key revoked successfully' };
  }

  async rotateApiKey(realm: Realm, serviceAccountId: string, apiKeyId: string) {
    await this.findById(realm, serviceAccountId);
    const oldKey = await this.prisma.apiKey.findFirst({
      where: { id: apiKeyId, serviceAccountId },
    });
    if (!oldKey) {
      throw new NotFoundException(`API key '${apiKeyId}' not found`);
    }

    // Create a new key with the same settings
    const newRaw = this.crypto.generateSecret(32);
    const newPrefix = newRaw.slice(0, 8);
    const newHash = await this.crypto.hashSecret(newRaw);

    const newKey = await this.prisma.apiKey.create({
      data: {
        serviceAccountId,
        keyPrefix: newPrefix,
        keyHash: newHash,
        name: oldKey.name ? `${oldKey.name} (rotated)` : undefined,
        scopes: oldKey.scopes,
        expiresAt: oldKey.expiresAt,
        // The new key replaces the old one, restrictions included: a rotation
        // must not drop the key's IP ranges or quotas.
        maxRequestsPerDay: oldKey.maxRequestsPerDay,
        maxRequestsPerMonth: oldKey.maxRequestsPerMonth,
        rateLimitPerMinute: oldKey.rateLimitPerMinute,
        requireIpRestriction: oldKey.requireIpRestriction,
        allowedIpRanges: oldKey.allowedIpRanges,
      },
      select: API_KEY_SELECT,
    });

    // Schedule old key for expiry after grace period (mark via expiresAt)
    const graceExpiry = new Date(Date.now() + ROTATION_GRACE_SECONDS * 1000);
    await this.prisma.apiKey.update({
      where: { id: apiKeyId },
      data: { expiresAt: graceExpiry },
    });

    return {
      newKey: {
        ...newKey,
        plainKey: newRaw,
        keyWarning: 'Store this key securely. It will not be shown again.',
      },
      oldKeyId: apiKeyId,
      gracePeriodEndsAt: graceExpiry,
    };
  }

  /**
   * Authorizes one use of an API key: the API key grant calls it for every
   * token it issues for a key. Checks, in order:
   *
   * 1. the key: it exists in `realmId`, is not revoked or expired, and its
   *    service account is enabled (any failure is `invalid_key`, so a caller
   *    cannot tell which one, nor that the key exists in another realm);
   * 2. the client IP, when the key requires it to be in `allowedIpRanges`;
   * 3. the per-minute rate limit, then the daily and monthly quotas (UTC
   *    minute, day and month), counted by {@link countUse}: in Redis when it
   *    is configured, in memory otherwise.
   *
   * Only an accepted use updates `lastUsedAt` and `requestCount`. The
   * monthly quota is counted per month: it used to compare the lifetime
   * `requestCount`, which never resets.
   *
   * Throws {@link ApiKeyRejectedError}; returns the key with its service
   * account.
   */
  async authorizeApiKey(
    realmId: string,
    plainKey: string,
    clientIp: string | undefined,
  ) {
    const apiKey = await this.findValidKey(realmId, plainKey);
    if (!apiKey) {
      throw new ApiKeyRejectedError(
        'invalid_key',
        'Invalid or expired API key',
      );
    }

    // With no ranges configured, nothing is allowed: the key asked for a
    // restriction, and an empty list must not turn it off.
    if (
      apiKey.requireIpRestriction &&
      !ipInRanges(clientIp, apiKey.allowedIpRanges)
    ) {
      throw new ApiKeyRejectedError(
        'ip_not_allowed',
        'The client IP address is not allowed to use this API key',
      );
    }

    // Fixed windows: the UTC minute, day and month. Each use counts against
    // every limit the key has, checked in that order.
    const now = new Date();
    const stamp = now.toISOString();
    const limits = [
      {
        max: apiKey.rateLimitPerMinute,
        reason: 'rate_limited',
        label: 'Rate limit',
        window: stamp.slice(0, 16),
        endsAt: Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate(),
          now.getUTCHours(),
          now.getUTCMinutes() + 1,
        ),
      },
      {
        max: apiKey.maxRequestsPerDay,
        reason: 'daily_quota_exceeded',
        label: 'Daily quota',
        reset: 'daily',
        window: stamp.slice(0, 10),
        endsAt: Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate() + 1,
        ),
      },
      {
        max: apiKey.maxRequestsPerMonth,
        reason: 'monthly_quota_exceeded',
        label: 'Monthly quota',
        reset: 'monthly',
        window: stamp.slice(0, 7),
        endsAt: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
      },
    ] as const;
    for (const limit of limits) {
      if (limit.max == null || limit.max <= 0) continue;
      const secondsLeft = Math.max(
        1,
        Math.ceil((limit.endsAt - now.getTime()) / 1000),
      );
      const count = await this.countUse(
        `apikey:${limit.reason}:${apiKey.id}:${limit.window}`,
        secondsLeft,
      );
      if (count > limit.max) {
        throw new ApiKeyRejectedError(
          limit.reason,
          `${limit.label} exceeded (${limit.max} requests)`,
          {
            max: limit.max,
            ...('reset' in limit
              ? { reset: limit.reset }
              : { retryAfterSeconds: secondsLeft }),
          },
        );
      }
    }

    // Usage statistics: fire-and-forget, a failed write must not fail the use.
    this.prisma.apiKey
      .update({
        where: { id: apiKey.id },
        data: { lastUsedAt: new Date(), requestCount: { increment: 1 } },
      })
      .catch(() => {
        // Non-critical — ignore failures
      });

    return apiKey;
  }

  /**
   * The realm's live key whose hash matches `plainKey`, or null. The first 8
   * characters are the stored lookup prefix; the full value is verified
   * against the stored hash.
   */
  private async findValidKey(realmId: string, plainKey: string) {
    if (plainKey.length < 8) return null;
    const candidates = await this.prisma.apiKey.findMany({
      where: {
        keyPrefix: plainKey.slice(0, 8),
        revoked: false,
        serviceAccount: { realmId },
      },
      include: { serviceAccount: true },
    });

    for (const candidate of candidates) {
      // Skip expired keys
      if (candidate.expiresAt && candidate.expiresAt < new Date()) continue;
      // Skip disabled service accounts
      if (!candidate.serviceAccount.enabled) continue;

      const { valid, rehash } = await this.crypto.verifySecret(
        candidate.keyHash,
        plainKey,
      );
      if (valid) {
        // Keys made before 0.5.2 are Argon2; move each to the fast format on
        // first use. Conditional on the hash just verified, like clients.
        if (rehash) {
          try {
            await this.prisma.apiKey.updateMany({
              where: { id: candidate.id, keyHash: candidate.keyHash },
              data: { keyHash: rehash },
            });
          } catch {
            // Retried on the next request.
          }
        }
        return candidate;
      }
    }
    return null;
  }

  /**
   * Counts one use in a window and returns the count so far. In Redis when
   * it is configured, so every replica shares the count. Without Redis (or
   * while it fails), in this process's memory: exact for a single replica;
   * with several replicas and no Redis each counts its own share, so a key
   * can get up to its limit once per replica.
   */
  private async countUse(key: string, ttlSeconds: number): Promise<number> {
    if (this.redis.isAvailable()) {
      try {
        return await this.redis.incr(key, ttlSeconds);
      } catch {
        // Count in memory until Redis is back.
      }
    }

    const now = Date.now();
    if (this.localCounters.size >= 10_000) {
      for (const [k, v] of this.localCounters) {
        if (v.expiresAt <= now) this.localCounters.delete(k);
      }
    }
    const entry = this.localCounters.get(key);
    if (!entry || entry.expiresAt <= now) {
      this.localCounters.set(key, {
        count: 1,
        expiresAt: now + ttlSeconds * 1000,
      });
      return 1;
    }
    return ++entry.count;
  }

  async getUsageMetrics(realm: Realm, serviceAccountId: string) {
    await this.findById(realm, serviceAccountId);

    const keys = await this.prisma.apiKey.findMany({
      where: { serviceAccountId },
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        revoked: true,
        expiresAt: true,
        lastUsedAt: true,
        requestCount: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const totalRequests = keys.reduce((sum, k) => sum + k.requestCount, 0);
    const lastUsedAt =
      keys
        .filter((k) => k.lastUsedAt !== null)
        .sort(
          (a, b) =>
            (b.lastUsedAt as Date).getTime() - (a.lastUsedAt as Date).getTime(),
        )[0]?.lastUsedAt ?? null;

    return {
      serviceAccountId,
      totalRequests,
      lastUsedAt,
      keys,
    };
  }
}
