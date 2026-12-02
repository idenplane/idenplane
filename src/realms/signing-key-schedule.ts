import { BadRequestException } from '@nestjs/common';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Upper bounds of the three settings (the admin API refuses more). */
export const MAX_ROTATION_DAYS = 3650;
export const MAX_PRE_PUBLISH_HOURS = 720;
export const MAX_RETAIN_DAYS = 3650;

/** The published keys: the active ones and the pending one of the schedule. */
export const PUBLISHED_KEYS = {
  OR: [{ active: true }, { activatesAt: { not: null } }],
};

/**
 * Active keys first, newest first: the current signing key leads, a key the
 * schedule published ahead of time comes last (a client that takes the first
 * JWKS key, against the spec, still gets the one that signs).
 */
export const PUBLISHED_KEY_ORDER = [
  { active: 'desc' as const },
  { createdAt: 'desc' as const },
];

/** A realm's rotation settings, as stored on the realm. */
export interface RotationSettings {
  /** A new key every this many days; 0 = no scheduled rotation. */
  signingKeyRotationDays: number;
  /** The new key is published this long before it signs. */
  signingKeyPrePublishHours: number;
  /** A replaced key stays published this long; 0 = automatic. */
  signingKeyRetainDays: number;
}

/**
 * The realm lifetimes a replaced key has to outlive: what it signed is
 * checked against it until these have passed (seconds).
 */
export interface RealmLifetimes {
  /** Access tokens and ID tokens. */
  accessTokenLifespan: number;
  /** The SSO session behind an ID token, which RP-initiated logout takes as id_token_hint. */
  refreshTokenLifespan: number;
  ssoSessionMaxLifespanRememberMe: number;
  /** Impersonation tokens. */
  impersonationMaxDuration: number;
}

/** A signing key as the schedule sees it. */
export interface ScheduledKey {
  id: string;
  kid: string;
  active: boolean;
  createdAt: Date;
  activatesAt: Date | null;
}

/** What one run of the schedule does for a realm. */
export interface RotationPlan {
  /** A pending key whose time has come: it becomes the signing key. */
  activate: ScheduledKey | null;
  /**
   * A new key is due: publish it now, to start signing at this time.
   * Null when none is due.
   */
  publish: { activatesAt: Date } | null;
  /** Replaced keys whose retention has ended: delete them. */
  retire: ScheduledKey[];
}

/** When a key started (or starts) signing. */
export function activationTime(key: ScheduledKey): Date {
  return key.activatesAt ?? key.createdAt;
}

/** A key published ahead of time that does not sign yet. */
export function isPending(key: ScheduledKey): boolean {
  return !key.active && key.activatesAt !== null;
}

/**
 * The shortest retention that is safe for a realm, in whole days: a day
 * more than the longest lifetime of anything its keys sign or that is
 * checked against them later. With the defaults that is the 30-day
 * "remember me" session: 31 days.
 */
export function minimumRetainDays(realm: RealmLifetimes): number {
  const longest = Math.max(
    realm.accessTokenLifespan,
    realm.refreshTokenLifespan,
    realm.ssoSessionMaxLifespanRememberMe,
    realm.impersonationMaxDuration,
    0,
  );
  return Math.ceil(longest / 86_400) + 1;
}

/** The retention that applies: the setting, but never under the minimum. */
export function effectiveRetainDays(
  settings: RotationSettings,
  realm: RealmLifetimes,
): number {
  return Math.max(settings.signingKeyRetainDays, minimumRetainDays(realm));
}

/**
 * Refuses settings the schedule cannot keep: a key must be published before
 * the period that makes it due is over.
 */
export function assertRotationSettings(settings: RotationSettings): void {
  const { signingKeyRotationDays: days, signingKeyPrePublishHours: hours } =
    settings;
  if (days > 0 && hours >= days * 24) {
    throw new BadRequestException(
      `signingKeyPrePublishHours (${hours}) must be shorter than the rotation period (signingKeyRotationDays ${days} = ${days * 24} hours)`,
    );
  }
}

/**
 * Newest first, the way every signing key query orders them: the current
 * signing key is the newest active key, and a pending key is newer still.
 */
function newestFirst(keys: readonly ScheduledKey[]): ScheduledKey[] {
  return [...keys].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
}

/**
 * What the schedule does for a realm at `now`. Pure: the scheduler applies
 * it under a per-realm lock, so a second run (another process, a failover)
 * plans against what the first did and finds nothing left to do.
 *
 * - A pending key whose `activatesAt` has come is activated, whatever the
 *   settings say now: it has been announced.
 * - With rotation on and no pending key, the next key is due
 *   `signingKeyRotationDays` after the current key started signing. It is
 *   published `signingKeyPrePublishHours` before that; a realm already past
 *   that point (rotation just turned on for an old key) publishes now and
 *   activates after the full pre-publish time, so clients always get it.
 * - With rotation on, a key that no longer signs is retired once the
 *   retention has passed since the next key took over. With rotation off
 *   nothing is retired: that stays an admin decision, as before.
 */
export function planRotation(
  keys: readonly ScheduledKey[],
  settings: RotationSettings,
  realm: RealmLifetimes,
  now: Date,
): RotationPlan {
  const sorted = newestFirst(keys);
  const pending = sorted.filter(isPending);
  const due = pending.find((k) => activationTime(k).getTime() <= now.getTime());
  const activate = due ?? null;

  // The keys that sign or signed, after this run's activation.
  const signing = sorted.filter((k) => k.active || k === activate);
  const current = signing[0];
  const stillPending = pending.filter((k) => k !== activate);

  const rotationOn = settings.signingKeyRotationDays > 0;
  let publish: RotationPlan['publish'] = null;
  if (rotationOn && current && stillPending.length === 0) {
    const preMs = settings.signingKeyPrePublishHours * HOUR_MS;
    const dueAt =
      activationTime(current).getTime() +
      settings.signingKeyRotationDays * DAY_MS;
    if (now.getTime() >= dueAt - preMs) {
      publish = {
        activatesAt: new Date(Math.max(dueAt, now.getTime() + preMs)),
      };
    }
  }

  const retire: ScheduledKey[] = [];
  if (rotationOn) {
    const retainMs = effectiveRetainDays(settings, realm) * DAY_MS;
    for (let i = 1; i < signing.length; i++) {
      // It stopped signing when the next newer key started.
      const replacedAt = activationTime(signing[i - 1]).getTime();
      if (now.getTime() >= replacedAt + retainMs) retire.push(signing[i]);
    }
  }

  return { activate, publish, retire };
}

/** The schedule of a realm as the admin API shows it. */
export interface RotationStatus {
  rotationDays: number;
  prePublishHours: number;
  retainDays: number;
  /** The retention that applies (the setting, or the computed minimum). */
  effectiveRetainDays: number;
  /** When the next key is published (null: rotation off, or already published). */
  nextPublishAt: string | null;
  /** When the next key starts signing (null: rotation off and none pending). */
  nextActivationAt: string | null;
  /** When each replaced key leaves the JWKS (null: rotation off). */
  retiresAt: Record<string, string | null>;
}

/** The upcoming steps of a realm's schedule, for display. */
export function rotationStatus(
  keys: readonly ScheduledKey[],
  settings: RotationSettings,
  realm: RealmLifetimes,
  now: Date,
): RotationStatus {
  const sorted = newestFirst(keys);
  const pending = sorted.find(isPending);
  const signing = sorted.filter((k) => k.active);
  const current = signing[0];
  const rotationOn = settings.signingKeyRotationDays > 0;
  const retainDays = effectiveRetainDays(settings, realm);

  let nextPublishAt: string | null = null;
  let nextActivationAt: string | null = null;
  if (pending) {
    nextActivationAt = activationTime(pending).toISOString();
  } else if (rotationOn && current) {
    const preMs = settings.signingKeyPrePublishHours * HOUR_MS;
    const dueAt =
      activationTime(current).getTime() +
      settings.signingKeyRotationDays * DAY_MS;
    const publishAt = Math.max(dueAt - preMs, now.getTime());
    nextPublishAt = new Date(publishAt).toISOString();
    nextActivationAt = new Date(
      Math.max(dueAt, publishAt + preMs),
    ).toISOString();
  }

  const retiresAt: Record<string, string | null> = {};
  for (let i = 1; i < signing.length; i++) {
    retiresAt[signing[i].kid] = rotationOn
      ? new Date(
          activationTime(signing[i - 1]).getTime() + retainDays * DAY_MS,
        ).toISOString()
      : null;
  }

  return {
    rotationDays: settings.signingKeyRotationDays,
    prePublishHours: settings.signingKeyPrePublishHours,
    retainDays: settings.signingKeyRetainDays,
    effectiveRetainDays: retainDays,
    nextPublishAt,
    nextActivationAt,
    retiresAt,
  };
}
