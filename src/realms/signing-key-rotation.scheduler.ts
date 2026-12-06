import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService, type GeneratedKeyPair } from '../crypto/jwk.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';
import {
  DEFAULT_SIGNING_ALGORITHM,
  sortedAlgorithms,
  type SigningAlgorithm,
} from '../crypto/signing-algorithms.js';
import { LeaderService } from '../cache/leader.service.js';
import { EventsService } from '../events/events.service.js';
import { OperationType, ResourceType } from '../events/event-types.js';
import { SCHEDULE_REALM_SELECT } from './realm-signing-keys.service.js';
import {
  PUBLISHED_KEYS,
  planRotation,
  type RotationPlan,
} from './signing-key-schedule.js';

/** How often the schedule is checked: activation is at most this late. */
export const ROTATION_TICK_MS = 5 * 60_000;

type ScheduleRealm = Prisma.RealmGetPayload<{
  select: typeof SCHEDULE_REALM_SELECT;
}>;

/** What a run did for one realm. */
export interface RotationOutcome {
  activated: string | null;
  published: { kid: string; activatesAt: Date } | null;
  retired: string[];
}

const NOTHING: RotationOutcome = {
  activated: null,
  published: null,
  retired: [],
};

/**
 * Runs every realm's signing key schedule (signing-key-schedule.ts): it
 * publishes the next key ahead of time, activates it when its time comes,
 * and retires replaced keys after their retention.
 *
 * - On the elected leader only (LeaderService), every ROTATION_TICK_MS.
 * - Each realm is planned and changed in one transaction under a per-realm
 *   advisory lock, against the keys as they are inside it: a second run (a
 *   failover overlap, a manual rotation in between) finds nothing left to
 *   do. A new key pair is generated before the lock and dropped if the plan
 *   no longer wants it.
 * - Every change is a write to realm_signing_keys, so every process drops
 *   its cached signing key, verification keys and JWKS (the database
 *   trigger), the same way a manual rotation does.
 * - Every change is an admin event of the realm, recorded even when the
 *   realm's admin events are off (as security events are).
 * - Each algorithm's keys (RS256, ES256, EdDSA) are a schedule of their
 *   own, on the realm's settings: a realm with ES256 keys rotates them as it
 *   rotates its RS256 keys.
 */
@Injectable()
export class SigningKeyRotationScheduler {
  private readonly logger = new Logger(SigningKeyRotationScheduler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly jwk: JwkService,
    private readonly leader: LeaderService,
    private readonly events: EventsService,
  ) {}

  @Interval(ROTATION_TICK_MS)
  async tick(): Promise<void> {
    if (!this.leader.isLeader()) return;
    await this.runAll(new Date());
  }

  /**
   * Every realm with a schedule, or with a key published ahead of time (it
   * activates even if rotation was turned off since).
   */
  async runAll(now: Date): Promise<void> {
    const realms = await this.prisma.realm.findMany({
      where: {
        OR: [
          { signingKeyRotationDays: { gt: 0 } },
          {
            signingKeys: {
              some: { active: false, activatesAt: { not: null } },
            },
          },
        ],
      },
      select: SCHEDULE_REALM_SELECT,
    });
    for (const realm of realms) {
      try {
        for (const algorithm of await this.algorithms(realm.id)) {
          await this.runRealm(realm, now, algorithm);
        }
      } catch (err) {
        this.logger.error(
          `Signing key schedule of realm ${realm.name} failed (retried next run): ${(err as Error).message}`,
        );
      }
    }
  }

  /** The algorithms a realm publishes keys of, RS256 first. */
  private async algorithms(realmId: string): Promise<SigningAlgorithm[]> {
    const keys = await this.prisma.realmSigningKey.findMany({
      where: { realmId, ...PUBLISHED_KEYS },
      select: { algorithm: true },
    });
    const algorithms = sortedAlgorithms(keys.map((k) => k.algorithm));
    return algorithms.length > 0 ? algorithms : [DEFAULT_SIGNING_ALGORITHM];
  }

  /**
   * One realm's schedule for the keys of one algorithm at `now` (tests move
   * the clock with it).
   */
  async runRealm(
    realm: ScheduleRealm,
    now: Date,
    algorithm: SigningAlgorithm = DEFAULT_SIGNING_ALGORITHM,
  ): Promise<RotationOutcome> {
    const before = planRotation(
      await this.keys(realm.id, algorithm),
      realm,
      realm,
      now,
    );
    if (!before.activate && !before.publish && before.retire.length === 0) {
      return NOTHING;
    }
    const keyPair = before.publish
      ? await this.jwk.generateKeyPair(algorithm)
      : null;
    const outcome = await this.prisma.$transaction((tx) =>
      this.apply(tx, realm, now, algorithm, keyPair),
    );
    await this.record(realm, algorithm, outcome);
    return outcome;
  }

  private async apply(
    tx: Prisma.TransactionClient,
    realm: ScheduleRealm,
    now: Date,
    algorithm: SigningAlgorithm,
    keyPair: GeneratedKeyPair | null,
  ): Promise<RotationOutcome> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`signing-keys:${realm.id}`}, 0))`;
    const plan: RotationPlan = planRotation(
      await this.keys(realm.id, algorithm, tx),
      realm,
      realm,
      now,
    );
    const outcome: RotationOutcome = {
      activated: null,
      published: null,
      retired: [],
    };
    if (plan.activate) {
      const { count } = await tx.realmSigningKey.updateMany({
        where: { id: plan.activate.id, active: false },
        data: { active: true },
      });
      if (count === 1) outcome.activated = plan.activate.kid;
    }
    if (plan.publish && keyPair) {
      await tx.realmSigningKey.create({
        data: {
          realmId: realm.id,
          ...signingKeySecrets.createData(this.crypto, keyPair),
          active: false,
          activatesAt: plan.publish.activatesAt,
        },
      });
      outcome.published = {
        kid: keyPair.kid,
        activatesAt: plan.publish.activatesAt,
      };
    }
    if (plan.retire.length > 0) {
      await tx.realmSigningKey.deleteMany({
        where: { realmId: realm.id, id: { in: plan.retire.map((k) => k.id) } },
      });
      outcome.retired = plan.retire.map((k) => k.kid);
    }
    return outcome;
  }

  private keys(
    realmId: string,
    algorithm: SigningAlgorithm,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    return db.realmSigningKey.findMany({
      where: { realmId, algorithm, ...PUBLISHED_KEYS },
      select: {
        id: true,
        kid: true,
        active: true,
        createdAt: true,
        activatesAt: true,
      },
    });
  }

  private async record(
    realm: ScheduleRealm,
    algorithm: SigningAlgorithm,
    outcome: RotationOutcome,
  ): Promise<void> {
    const event = (
      operationType: (typeof OperationType)[keyof typeof OperationType],
      kid: string,
      representation: Record<string, unknown>,
    ) =>
      this.events.recordAdminEvent({
        realmId: realm.id,
        adminUserId: 'system',
        operationType,
        resourceType: ResourceType.REALM,
        resourcePath: `/admin/realms/${realm.name}/keys/${kid}`,
        representation: { kid, algorithm, scheduled: true, ...representation },
        always: true,
      });
    if (outcome.activated) {
      this.logger.log(
        `Realm ${realm.name}: scheduled signing key ${outcome.activated} now signs.`,
      );
      await event(OperationType.UPDATE, outcome.activated, {
        action: 'activated',
      });
    }
    if (outcome.published) {
      const at = outcome.published.activatesAt.toISOString();
      this.logger.log(
        `Realm ${realm.name}: next signing key ${outcome.published.kid} published; it signs from ${at}.`,
      );
      await event(OperationType.CREATE, outcome.published.kid, {
        action: 'published',
        activatesAt: at,
      });
    }
    for (const kid of outcome.retired) {
      this.logger.log(
        `Realm ${realm.name}: signing key ${kid} retired after its retention.`,
      );
      await event(OperationType.DELETE, kid, { action: 'retired' });
    }
  }
}
