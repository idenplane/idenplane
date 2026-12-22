import {
  LoginEventType,
  type LoginEventTypeValue,
} from '../events/event-types.js';

/**
 * The one list of event types a webhook can subscribe to. The admin API
 * serves it (GET /admin/realms/{realm}/webhooks/event-types), the admin
 * console builds its form from it, and the docs table is checked against it
 * (webhook-event-types.spec.ts), so none of them can drift from what the
 * server sends.
 */
export interface WebhookEventTypeInfo {
  type: string;
  category: 'login' | 'registration' | 'admin' | 'nhi';
  description: string;
}

/**
 * Login events are sent as `user.<type in lower case>`. Typed as a full
 * record: a new login event type does not compile until it is described.
 * `null` marks a type no code records yet, which is left out of the list
 * rather than offered as a subscription that never fires.
 */
const LOGIN_EVENT_DESCRIPTIONS: Record<LoginEventTypeValue, string | null> = {
  LOGIN: 'A user signed in (also through an external identity provider)',
  LOGIN_ERROR: 'A sign-in failed',
  LOGOUT: 'A user signed out',
  LOGOUT_ERROR: 'A post-logout redirect was refused',
  REGISTER: 'A user registered through the hosted registration page',
  TOKEN_REFRESH: 'A refresh token was used',
  TOKEN_REFRESH_ERROR: 'A refresh token grant failed',
  CODE_TO_TOKEN: 'An authorization code was exchanged for tokens',
  CODE_TO_TOKEN_ERROR: null,
  CLIENT_LOGIN: 'A client signed in with the client credentials grant',
  CLIENT_LOGIN_ERROR: 'A client credentials grant failed',
  FEDERATED_LOGIN: null,
  MFA_CHALLENGE: 'A second factor was asked for',
  MFA_VERIFY: 'A second factor was verified',
  MFA_VERIFY_ERROR: 'A second factor was wrong',
  PASSWORD_RESET: 'A user reset their password',
  DEVICE_CODE_TO_TOKEN: 'A device code was exchanged for tokens',
  IMPERSONATION_START: 'An admin started impersonating a user',
  IMPERSONATION_END: 'An impersonation session ended',
  AUTHZ_DECISION: 'An application asked the decision API about a user',
  AUTHZ_DENIED: "A client's authorization policy refused a user",
  UPDATE_EMAIL: 'A user changed their email address',
  SEND_UPDATE_EMAIL: 'A user asked to change their email address',
  REVOKE_GRANT: "A user revoked an application's access",
  FEDERATED_IDENTITY_LINK: 'A user linked an identity provider account',
  REMOVE_FEDERATED_IDENTITY: 'A user unlinked an identity provider account',
  CLIENT_REGISTER: 'A client registered itself (dynamic client registration)',
  CLIENT_REGISTER_ERROR:
    'A dynamic client registration, update or deletion was refused',
  CLIENT_UPDATE: 'A registered client changed its registration',
  CLIENT_DELETE: 'A registered client deleted its registration',
  TOKEN_EXCHANGE: 'A client exchanged an access token (token exchange)',
  TOKEN_EXCHANGE_ERROR: 'A token exchange was refused',
  UPDATE_CREDENTIAL: 'A user added a second factor',
  REMOVE_CREDENTIAL: 'A user removed a second factor',
};

/** The webhook event type a login event is sent as. */
export function loginWebhookEventType(type: LoginEventTypeValue): string {
  return `user.${type.toLowerCase()}`;
}

/** Sent for admin changes (EventsService.recordAdminEvent). */
export const AdminWebhookEventType = {
  USER_CREATED: 'user.created',
  USER_UPDATED: 'user.updated',
  USER_DELETED: 'user.deleted',
  ROLE_ASSIGNED: 'role.assigned',
  ROLE_REMOVED: 'role.removed',
  GROUP_CREATED: 'group.created',
  GROUP_UPDATED: 'group.updated',
  GROUP_DELETED: 'group.deleted',
  GROUP_MEMBER_ADDED: 'group.member_added',
  GROUP_MEMBER_REMOVED: 'group.member_removed',
  CLIENT_CREATED: 'client.created',
  CLIENT_UPDATED: 'client.updated',
  CLIENT_DELETED: 'client.deleted',
  REALM_UPDATED: 'realm.updated',
} as const;

export type AdminWebhookEventTypeValue =
  (typeof AdminWebhookEventType)[keyof typeof AdminWebhookEventType];

const ADMIN_EVENT_DESCRIPTIONS: Record<AdminWebhookEventTypeValue, string> = {
  'user.created': 'An admin (or SCIM) created a user',
  'user.updated': "An admin (or SCIM) changed a user's profile",
  'user.deleted': 'An admin (or SCIM) deleted a user',
  'role.assigned': 'An admin granted roles to a user or a group',
  'role.removed': 'An admin revoked roles from a user or a group',
  'group.created': 'An admin (or SCIM) created a group',
  'group.updated': 'An admin (or SCIM) renamed or changed a group',
  'group.deleted': 'An admin (or SCIM) deleted a group',
  'group.member_added': 'An admin (or SCIM) added a user to a group',
  'group.member_removed': 'An admin (or SCIM) removed a user from a group',
  'client.created': 'An admin created a client',
  'client.updated': 'An admin changed a client',
  'client.deleted': 'An admin deleted a client',
  'realm.updated': "An admin changed the realm's settings",
};

export const WEBHOOK_EVENT_TYPES: readonly WebhookEventTypeInfo[] = [
  ...(
    Object.entries(LOGIN_EVENT_DESCRIPTIONS) as Array<
      [LoginEventTypeValue, string | null]
    >
  ).flatMap(([type, description]) =>
    description === null
      ? []
      : [
          {
            type: loginWebhookEventType(LoginEventType[type]),
            category: 'login' as const,
            description,
          },
        ],
  ),
  {
    type: 'user.registered',
    category: 'registration',
    description:
      'A user registered through the registration API (no approval needed)',
  },
  {
    type: 'user.approval_pending',
    category: 'registration',
    description:
      'A registration through the registration API awaits admin approval',
  },
  {
    type: 'user.approved',
    category: 'registration',
    description: 'An admin approved a pending registration',
  },
  {
    type: 'user.rejected',
    category: 'registration',
    description: 'An admin rejected a pending registration',
  },
  ...(
    Object.entries(ADMIN_EVENT_DESCRIPTIONS) as Array<
      [AdminWebhookEventTypeValue, string]
    >
  ).map(([type, description]) => ({
    type,
    category: 'admin' as const,
    description,
  })),
  {
    type: 'nhi.credential.rotation_due',
    category: 'nhi',
    description:
      "A non-human identity's credential reached its rotation threshold",
  },
];

/** Matches everything. */
export const WILDCARD_ALL = '*';

const SEGMENT = /^[^.*\s]+$/;

/**
 * Whether a subscription entry is well formed: `*`, a `prefix.*` wildcard
 * whose prefix is one or more dot-separated segments, or a name without `*`.
 * A `*` anywhere else (`us*`, `user.*.x`, `**`) is refused rather than taken
 * literally, since it could never match.
 */
export function isValidEventTypePattern(pattern: string): boolean {
  if (pattern === WILDCARD_ALL) return true;
  const exact = pattern.endsWith('.*') ? pattern.slice(0, -2) : pattern;
  if (exact.length === 0) return false;
  return exact.split('.').every((segment) => SEGMENT.test(segment));
}

/**
 * Why a subscription entry is refused, or null when it is accepted: it must
 * be well formed (isValidEventTypePattern), and a `prefix.*` wildcard must
 * cover at least one event type, so `usr.*` is a 400 rather than a webhook
 * that never fires. An exact name is not checked against the list: names
 * accepted before the list existed stay valid.
 */
export function eventTypePatternProblem(pattern: string): string | null {
  if (!isValidEventTypePattern(pattern)) {
    return `'${pattern}' is not a valid event type: use a name such as 'user.login', a wildcard such as 'user.*', or '*'`;
  }
  if (
    pattern !== WILDCARD_ALL &&
    pattern.endsWith('.*') &&
    !WEBHOOK_EVENT_TYPES.some((e) => eventTypeMatches(pattern, e.type))
  ) {
    return `'${pattern}' matches no event type`;
  }
  return null;
}

/**
 * Whether a subscription entry covers an event type: `*` covers every type,
 * `user.*` every type under `user.` (at any depth, so `nhi.*` covers
 * `nhi.credential.rotation_due`), and a name covers only itself.
 */
export function eventTypeMatches(pattern: string, eventType: string): boolean {
  if (pattern === WILDCARD_ALL) return true;
  if (pattern.endsWith('.*')) {
    return eventType.startsWith(pattern.slice(0, -1));
  }
  return pattern === eventType;
}

/**
 * Every subscription entry that covers `eventType`: the type itself, `*`,
 * and a `prefix.*` for each of its prefixes. The scheduler finds the
 * subscribed webhooks with one `hasSome` query on these.
 */
export function patternsMatching(eventType: string): string[] {
  const patterns = [eventType, WILDCARD_ALL];
  const segments = eventType.split('.');
  for (let i = 1; i < segments.length; i++) {
    patterns.push(`${segments.slice(0, i).join('.')}.*`);
  }
  return patterns;
}
