import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { keyIdOf, ringKey, type RingKey } from '../crypto/key-ring.js';
import { kmsConfigFromEnv, type KmsConfig } from '../crypto/kms/kms-config.js';
import type { KmsProvider } from '../crypto/kms/kms-provider.js';
import { createKmsProvider } from '../crypto/kms/create-kms-provider.js';

/** The advisory lock taken to create the first data key (arbitrary). */
export const DATA_KEY_LOCK_KEY = 7_204_311_864;

/** After a failed refresh, the next attempt comes this much later at most. */
const REFRESH_RETRY_MS = 60_000;

export interface DataKeyRow {
  id: string;
  keyId: string;
  provider: string;
  kmsKeyRef: string;
  wrappedKey: string;
  createdAt: Date;
}

/**
 * Envelope encryption with an external KMS (SECRETS_KMS_PROVIDER): the
 * secrets are encrypted with a data key, the data key is stored in
 * `encryption_data_keys` wrapped by the KMS key, and only its unwrapped
 * copy in memory is ever used, for SECRETS_KMS_CACHE_TTL_SECONDS at most.
 *
 * At start, before anything reads a secret (every onModuleInit runs before
 * SecretsAtRestService's start-up sweep and before the server listens):
 *
 * - the first start with a KMS key creates its data key, once for the
 *   whole cluster (under an advisory lock);
 * - every data key of the configured provider is unwrapped and installed in
 *   CryptoService: the newest one of the configured KMS key encrypts
 *   (unless SECRETS_KMS_ACTIVE=false), the others decrypt only, and so does
 *   WEBHOOK_SECRET_KEY from then on.
 *
 * The keys are unwrapped again every half TTL. If the KMS stays unreachable
 * (or access to the key is revoked) past the TTL, the values under those
 * keys can no longer be read or written until it is back: revoking the KMS
 * key takes effect within the TTL.
 *
 * Without SECRETS_KMS_PROVIDER nothing changes: WEBHOOK_SECRET_KEY encrypts.
 */
@Injectable()
export class DataKeysService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DataKeysService.name);
  private config?: KmsConfig;
  private provider?: KmsProvider;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  /** The provider for the configuration (tests replace it with a fake). */
  protected createProvider(config: KmsConfig): KmsProvider {
    return createKmsProvider(config);
  }

  async onModuleInit(): Promise<void> {
    // Throws KmsConfigError, naming every variable that is wrong.
    this.config = kmsConfigFromEnv(process.env);
    if (!this.config) {
      await this.warnIfDataKeysStored();
      return;
    }
    this.provider = this.createProvider(this.config);
    try {
      await this.load();
    } catch (err) {
      throw new Error(
        `Secrets at rest: cannot use the KMS (${this.config.provider}, key ${this.config.keyId}): ${(err as Error).message}`,
        { cause: err },
      );
    }
    this.schedule(this.config.cacheTtlMs / 2);
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The KMS configuration in use, for the admin API; null without one. */
  describe(): {
    provider: string;
    keyId: string;
    active: boolean;
    cacheTtlSeconds: number;
  } | null {
    if (!this.config) return null;
    return {
      provider: this.config.provider,
      keyId: this.config.keyId,
      active: this.config.active,
      cacheTtlSeconds: this.config.cacheTtlMs / 1000,
    };
  }

  /** The stored data keys, for the admin API (never key material). */
  async list(): Promise<
    Array<Omit<DataKeyRow, 'wrappedKey'> & { loaded: boolean }>
  > {
    const loaded = new Set(this.crypto.describeKeys().map((k) => k.id));
    const rows = await this.prisma.encryptionDataKey.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        keyId: true,
        provider: true,
        kmsKeyRef: true,
        createdAt: true,
      },
    });
    return rows.map((row) => ({ ...row, loaded: loaded.has(row.keyId) }));
  }

  /**
   * Make sure the configured KMS key has a data key, unwrap every data key
   * of the provider, and install them. Throws if the active one cannot be
   * unwrapped; a decrypt-only one that cannot is logged and left out.
   */
  async load(): Promise<void> {
    const config = this.config!;
    const provider = this.provider!;
    await this.ensureDataKey(provider);

    const rows = (await this.prisma.encryptionDataKey.findMany({
      orderBy: { createdAt: 'desc' },
    })) as DataKeyRow[];
    const mine = rows.filter((row) => row.provider === provider.name);
    const foreign = rows.length - mine.length;
    if (foreign > 0) {
      this.logger.warn(
        `${foreign} stored data key(s) belong to another KMS provider than ${provider.name}; values encrypted with them cannot be read. Run the re-encryption job with that provider configured before switching.`,
      );
    }
    const activeRow = mine.find((row) => row.kmsKeyRef === provider.keyRef);
    const expiresAt = Date.now() + config.cacheTtlMs;

    let active: RingKey | undefined;
    const decryptOnly: RingKey[] = [];
    await Promise.all(
      mine.map(async (row) => {
        let key: RingKey;
        try {
          key = await this.unwrap(provider, row, expiresAt);
        } catch (err) {
          if (row === activeRow) throw err;
          this.logger.error(
            `Cannot unwrap the data key ${row.keyId} (${row.provider}, ${row.kmsKeyRef}): ${(err as Error).message}. Values encrypted with it cannot be read.`,
          );
          return;
        }
        if (row === activeRow && config.active) active = key;
        else decryptOnly.push(key);
      }),
    );
    this.crypto.installDataKeys(active, decryptOnly);
  }

  /** The newest data key of the configured KMS key, created if none. */
  private async ensureDataKey(provider: KmsProvider): Promise<void> {
    const where = { provider: provider.name, kmsKeyRef: provider.keyRef };
    if (await this.prisma.encryptionDataKey.count({ where })) return;
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(${DATA_KEY_LOCK_KEY})`,
        );
        // Another process may have created it while this one waited.
        if (await tx.encryptionDataKey.count({ where })) return;
        const generated = await provider.generateDataKey();
        await tx.encryptionDataKey.create({
          data: {
            ...where,
            keyId: keyIdOf(generated.plaintext),
            wrappedKey: generated.wrapped,
          },
        });
        this.logger.log(
          `Created a data key for secrets at rest, wrapped by ${provider.name} key ${provider.keyRef}`,
        );
      },
      { maxWait: 60_000, timeout: 60_000 },
    );
  }

  private async unwrap(
    provider: KmsProvider,
    row: DataKeyRow,
    expiresAt: number,
  ): Promise<RingKey> {
    const key = await provider.unwrap(row.wrappedKey, row.kmsKeyRef);
    if (keyIdOf(key) !== row.keyId) {
      throw new Error(
        `the KMS unwrapped data key ${row.keyId} to a different key (id ${keyIdOf(key)})`,
      );
    }
    return ringKey(key, {
      label: `${row.provider} data key (${row.kmsKeyRef})`,
      source: 'kms',
      expiresAt,
    });
  }

  /** Unwrap again in `ms`, and keep doing so. */
  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      void this.refresh();
    }, ms);
    this.timer.unref();
  }

  /** One refresh: on failure, retried sooner, while the keys still last. */
  async refresh(): Promise<void> {
    const ttl = this.config!.cacheTtlMs;
    try {
      await this.load();
      this.schedule(ttl / 2);
    } catch (err) {
      this.logger.error(
        `Could not unwrap the data keys again (${this.config!.provider}): ${(err as Error).message}. The keys in memory stay usable until they expire; retrying.`,
      );
      this.schedule(Math.min(ttl / 2, REFRESH_RETRY_MS));
    }
  }

  private async warnIfDataKeysStored(): Promise<void> {
    const stored = await this.prisma.encryptionDataKey.count();
    if (stored > 0) {
      this.logger.warn(
        `${stored} KMS data key(s) are stored but SECRETS_KMS_PROVIDER is not set: secrets encrypted with them cannot be read. Configure the KMS again, or re-encrypt with it configured (SECRETS_KMS_ACTIVE=false) before removing it.`,
      );
    }
  }
}
