import { BadRequestException } from '@nestjs/common';
import {
  assertRotationSettings,
  effectiveRetainDays,
  minimumRetainDays,
  planRotation,
  rotationStatus,
  type RealmLifetimes,
  type RotationSettings,
  type ScheduledKey,
} from './signing-key-schedule.js';

const H = 3_600_000;
const D = 24 * H;
const T0 = Date.parse('2027-01-01T00:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms);

const LIFETIMES: RealmLifetimes = {
  accessTokenLifespan: 300,
  refreshTokenLifespan: 1800,
  ssoSessionMaxLifespanRememberMe: 30 * 86_400,
  impersonationMaxDuration: 1800,
};
const ON: RotationSettings = {
  signingKeyRotationDays: 90,
  signingKeyPrePublishHours: 24,
  signingKeyRetainDays: 0,
};
const OFF: RotationSettings = { ...ON, signingKeyRotationDays: 0 };

let n = 0;
const key = (
  createdAt: number,
  opts: Partial<Pick<ScheduledKey, 'active' | 'activatesAt'>> = {},
): ScheduledKey => {
  n++;
  return {
    id: `id-${n}`,
    kid: `kid-${n}`,
    active: opts.active ?? true,
    createdAt: at(createdAt),
    activatesAt: opts.activatesAt ?? null,
  };
};

describe('signing key schedule', () => {
  describe('retention', () => {
    it('is a day more than the longest lifetime: 31 days with the defaults', () => {
      expect(minimumRetainDays(LIFETIMES)).toBe(31);
      expect(
        minimumRetainDays({
          ...LIFETIMES,
          ssoSessionMaxLifespanRememberMe: 0,
        }),
      ).toBe(2);
      expect(
        minimumRetainDays({
          ...LIFETIMES,
          ssoSessionMaxLifespanRememberMe: 0,
          accessTokenLifespan: 3 * 86_400 + 1,
        }),
      ).toBe(5);
    });

    it('takes the setting when longer, never less than the minimum', () => {
      expect(
        effectiveRetainDays({ ...ON, signingKeyRetainDays: 0 }, LIFETIMES),
      ).toBe(31);
      expect(
        effectiveRetainDays({ ...ON, signingKeyRetainDays: 5 }, LIFETIMES),
      ).toBe(31);
      expect(
        effectiveRetainDays({ ...ON, signingKeyRetainDays: 60 }, LIFETIMES),
      ).toBe(60);
    });
  });

  describe('settings', () => {
    it('refuses a pre-publish time as long as the period', () => {
      expect(() =>
        assertRotationSettings({
          ...ON,
          signingKeyRotationDays: 1,
          signingKeyPrePublishHours: 24,
        }),
      ).toThrow(BadRequestException);
      expect(() =>
        assertRotationSettings({
          ...ON,
          signingKeyRotationDays: 2,
          signingKeyPrePublishHours: 24,
        }),
      ).not.toThrow();
      // Off: nothing to keep.
      expect(() =>
        assertRotationSettings({ ...OFF, signingKeyPrePublishHours: 720 }),
      ).not.toThrow();
    });
  });

  describe('planRotation', () => {
    it('does nothing before the next key is due, or with rotation off', () => {
      const keys = [key(0)];
      expect(planRotation(keys, ON, LIFETIMES, at(89 * D - H))).toEqual({
        activate: null,
        publish: null,
        retire: [],
      });
      expect(planRotation(keys, OFF, LIFETIMES, at(400 * D))).toEqual({
        activate: null,
        publish: null,
        retire: [],
      });
    });

    it('publishes the next key pre-publish hours before it is due, to activate when due', () => {
      const keys = [key(0)];
      const plan = planRotation(keys, ON, LIFETIMES, at(89 * D));
      expect(plan.publish).toEqual({ activatesAt: at(90 * D) });
      expect(plan.activate).toBeNull();
    });

    it('a realm long past due publishes now and still gives clients the whole pre-publish time', () => {
      const keys = [key(0)];
      const now = 400 * D;
      expect(planRotation(keys, ON, LIFETIMES, at(now)).publish).toEqual({
        activatesAt: at(now + 24 * H),
      });
    });

    it('with a key already pending, publishes no other; activates it when its time comes', () => {
      const current = key(0);
      const next = key(89 * D, { active: false, activatesAt: at(90 * D) });
      const before = planRotation(
        [current, next],
        ON,
        LIFETIMES,
        at(90 * D - 1),
      );
      expect(before).toEqual({ activate: null, publish: null, retire: [] });

      const due = planRotation([current, next], ON, LIFETIMES, at(90 * D));
      expect(due.activate).toBe(next);
      expect(due.publish).toBeNull();
      // The key it replaces is kept for the retention.
      expect(due.retire).toEqual([]);
    });

    it('activates a pending key even after rotation was turned off', () => {
      const next = key(89 * D, { active: false, activatesAt: at(90 * D) });
      expect(
        planRotation([key(0), next], OFF, LIFETIMES, at(91 * D)).activate,
      ).toBe(next);
    });

    it('retires a replaced key once the retention has passed since its successor took over', () => {
      const old = key(0);
      const current = key(89 * D, { activatesAt: at(90 * D) });
      const retainEnds = 90 * D + 31 * D;
      expect(
        planRotation([old, current], ON, LIFETIMES, at(retainEnds - 1)).retire,
      ).toEqual([]);
      expect(
        planRotation([old, current], ON, LIFETIMES, at(retainEnds)).retire,
      ).toEqual([old]);
      // With rotation off, nothing is retired: that stays an admin decision.
      expect(
        planRotation([old, current], OFF, LIFETIMES, at(retainEnds)).retire,
      ).toEqual([]);
    });

    it('counts a manually rotated key (no activatesAt) from its creation', () => {
      const old = key(0);
      const manual = key(10 * D);
      expect(
        planRotation([old, manual], ON, LIFETIMES, at(41 * D)).retire,
      ).toEqual([old]);
      // The next scheduled key is due 90 days after the manual one.
      expect(
        planRotation([old, manual], ON, LIFETIMES, at(99 * D)).publish,
      ).toEqual({
        activatesAt: at(100 * D),
      });
    });

    it('a configured retention longer than the minimum applies', () => {
      const old = key(0);
      const current = key(89 * D, { activatesAt: at(90 * D) });
      const settings = { ...ON, signingKeyRetainDays: 60 };
      expect(
        planRotation([old, current], settings, LIFETIMES, at(150 * D - 1))
          .retire,
      ).toEqual([]);
      expect(
        planRotation([old, current], settings, LIFETIMES, at(150 * D)).retire,
      ).toEqual([old]);
    });

    it('is idempotent: applying a plan leaves nothing for the same instant', () => {
      const old = key(0);
      const current = key(89 * D, { activatesAt: at(90 * D) });
      const now = at(179 * D);
      const plan = planRotation([old, current], ON, LIFETIMES, now);
      expect(plan.publish).toEqual({ activatesAt: at(180 * D) });
      expect(plan.retire).toEqual([old]);
      // What the scheduler writes for that plan.
      const after = [
        current,
        {
          ...key(179 * D),
          active: false,
          activatesAt: plan.publish!.activatesAt,
        },
      ];
      expect(planRotation(after, ON, LIFETIMES, now)).toEqual({
        activate: null,
        publish: null,
        retire: [],
      });
    });

    it('a whole cycle: publish, activate, keep, retire', () => {
      let keys: ScheduledKey[] = [key(0)];
      const step = (ms: number) => {
        const plan = planRotation(keys, ON, LIFETIMES, at(ms));
        if (plan.activate) {
          keys = keys.map((k) =>
            k === plan.activate ? { ...k, active: true } : k,
          );
        }
        if (plan.publish) {
          keys = [
            ...keys,
            {
              ...key(ms),
              active: false,
              activatesAt: plan.publish.activatesAt,
            },
          ];
        }
        keys = keys.filter((k) => !plan.retire.includes(k));
        return plan;
      };
      const first = keys[0]!;
      expect(step(89 * D).publish).not.toBeNull();
      expect(keys.map((k) => k.active)).toEqual([true, false]);
      expect(step(90 * D).activate).not.toBeNull();
      expect(keys.every((k) => k.active)).toBe(true);
      expect(step(120 * D).retire).toEqual([]);
      expect(step(121 * D).retire.map((k) => k.kid)).toEqual([first.kid]);
      expect(keys).toHaveLength(1);
    });
  });

  describe('rotationStatus', () => {
    it('shows when the next key is published and signs, and when previous keys go', () => {
      const old = key(0);
      const current = key(89 * D, { activatesAt: at(90 * D) });
      const s = rotationStatus([old, current], ON, LIFETIMES, at(100 * D));
      expect(s).toEqual({
        rotationDays: 90,
        prePublishHours: 24,
        retainDays: 0,
        effectiveRetainDays: 31,
        nextPublishAt: at(179 * D).toISOString(),
        nextActivationAt: at(180 * D).toISOString(),
        retiresAt: { [old.kid]: at(121 * D).toISOString() },
      });
    });

    it('with a pending key, shows its activation; with rotation off, nothing is scheduled', () => {
      const current = key(0);
      const next = key(89 * D, { active: false, activatesAt: at(90 * D) });
      const s = rotationStatus([current, next], ON, LIFETIMES, at(89 * D));
      expect(s.nextPublishAt).toBeNull();
      expect(s.nextActivationAt).toBe(at(90 * D).toISOString());

      const off = rotationStatus([key(0), key(D)], OFF, LIFETIMES, at(2 * D));
      expect(off.nextPublishAt).toBeNull();
      expect(off.nextActivationAt).toBeNull();
      expect(Object.values(off.retiresAt)).toEqual([null]);
    });
  });
});
