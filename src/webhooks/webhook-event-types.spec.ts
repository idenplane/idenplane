import { readFileSync } from 'fs';
import { join } from 'path';
import { LoginEventType } from '../events/event-types.js';
import {
  AdminWebhookEventType,
  WEBHOOK_EVENT_TYPES,
  eventTypeMatches,
  eventTypePatternProblem,
  isValidEventTypePattern,
  loginWebhookEventType,
  patternsMatching,
} from './webhook-event-types.js';

describe('webhook event types', () => {
  const types = WEBHOOK_EVENT_TYPES.map((e) => e.type);

  describe('the list', () => {
    it('has each type once, each with a description', () => {
      expect(new Set(types).size).toBe(types.length);
      for (const e of WEBHOOK_EVENT_TYPES) {
        expect(e.description.length).toBeGreaterThan(0);
        expect(isValidEventTypePattern(e.type)).toBe(true);
        expect(e.type).not.toContain('*');
      }
    });

    it('has every login event that is recorded, as user.<type>', () => {
      // Declared but recorded nowhere: offering them would be a
      // subscription that never fires.
      const notRecorded: string[] = [
        LoginEventType.FEDERATED_LOGIN,
        LoginEventType.CODE_TO_TOKEN_ERROR,
      ];
      for (const t of Object.values(LoginEventType)) {
        if (notRecorded.includes(t)) {
          expect(types).not.toContain(loginWebhookEventType(t));
        } else {
          expect(types).toContain(loginWebhookEventType(t));
        }
      }
      expect(types).toContain('user.login_error');
      expect(types).toContain('user.authz_denied');
    });

    it('has the registration, admin and NHI events', () => {
      for (const t of Object.values(AdminWebhookEventType)) {
        expect(types).toContain(t);
      }
      expect(types).toEqual(
        expect.arrayContaining([
          'user.registered',
          'user.approval_pending',
          'user.approved',
          'user.rejected',
          'nhi.credential.rotation_due',
        ]),
      );
      expect(types).not.toContain('webhook.test');
    });

    it('is the list the webhooks guide publishes', () => {
      const guide = readFileSync(
        join(process.cwd(), 'docs/docs/guides/webhooks.mdx'),
        'utf8',
      );
      // The tables of the "Event Types" section, one type per row.
      const section = guide.slice(
        guide.indexOf('### Event Types'),
        guide.indexOf('### Wildcards'),
      );
      const documented = new Set(
        [...section.matchAll(/^\| `([a-z0-9_.]+)` \|/gm)].map((m) => m[1]),
      );
      expect(documented.size).toBeGreaterThan(0);
      const missing = types.filter((t) => !documented.has(t));
      const extra = [...documented].filter((t) => !types.includes(t));
      expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    });

    it('is described in the admin console, in the same English words', () => {
      // The console shows each description in its own language, from the
      // `webhooks` namespace (`event.<type>`); the admin-ui parity test holds
      // every other language to the English keys. A new event type needs an
      // entry there, and a changed description the same change there.
      const locale = JSON.parse(
        readFileSync(
          join(process.cwd(), 'admin-ui/src/i18n/locales/en/webhooks.json'),
          'utf8',
        ),
      ) as Record<string, string>;
      const described = Object.fromEntries(
        Object.entries(locale)
          .filter(([key]) => key.startsWith('event.'))
          .map(([key, text]) => [key.slice('event.'.length), text]),
      );
      expect(described).toEqual(
        Object.fromEntries(
          WEBHOOK_EVENT_TYPES.map((e) => [e.type, e.description]),
        ),
      );
    });
  });

  describe('matching', () => {
    it.each([
      ['*', 'user.login', true],
      ['*', 'nhi.credential.rotation_due', true],
      ['user.*', 'user.login', true],
      ['user.*', 'user.created', true],
      ['user.*', 'role.assigned', false],
      ['user.*', 'username.x', false],
      ['nhi.*', 'nhi.credential.rotation_due', true],
      ['nhi.credential.*', 'nhi.credential.rotation_due', true],
      ['user.login', 'user.login', true],
      ['user.login', 'user.login_error', false],
      ['user', 'user.login', false],
    ])('%s covers %s: %s', (pattern, eventType, expected) => {
      expect(eventTypeMatches(pattern, eventType)).toBe(expected);
    });

    it('lists every entry that covers a type, for the delivery query', () => {
      expect(patternsMatching('nhi.credential.rotation_due').sort()).toEqual(
        [
          'nhi.credential.rotation_due',
          '*',
          'nhi.*',
          'nhi.credential.*',
        ].sort(),
      );
      expect(patternsMatching('user.login').sort()).toEqual(
        ['user.login', '*', 'user.*'].sort(),
      );
    });

    it('agrees with eventTypeMatches for every listed type', () => {
      for (const type of types) {
        for (const pattern of patternsMatching(type)) {
          expect(eventTypeMatches(pattern, type)).toBe(true);
        }
      }
    });
  });

  describe('validation', () => {
    it.each(['*', 'user.*', 'nhi.*', 'nhi.credential.*', 'user.login'])(
      'accepts %s',
      (pattern) => {
        expect(eventTypePatternProblem(pattern)).toBeNull();
      },
    );

    it('accepts an exact name it does not know, as before', () => {
      expect(eventTypePatternProblem('token.issued')).toBeNull();
    });

    it.each([
      '',
      '**',
      'us*',
      'user*',
      '*.login',
      'user.*.x',
      'user..login',
      '.*',
      'user login',
      'user.',
    ])('refuses the malformed %p', (pattern) => {
      expect(eventTypePatternProblem(pattern)).toMatch(/not a valid/);
    });

    it('refuses a wildcard that matches no event type', () => {
      expect(eventTypePatternProblem('usr.*')).toBe(
        "'usr.*' matches no event type",
      );
    });
  });
});
