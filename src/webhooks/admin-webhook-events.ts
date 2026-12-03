import {
  OperationType,
  type OperationTypeValue,
} from '../events/event-types.js';
import {
  AdminWebhookEventType,
  type AdminWebhookEventTypeValue,
} from './webhook-event-types.js';

export interface AdminChange {
  operationType: OperationTypeValue;
  resourcePath: string;
  /** The id a successful creation returned, when there is one. */
  createdId?: string;
}

export interface AdminWebhookEvent {
  eventType: AdminWebhookEventTypeValue;
  /** Ids taken from the path (and `createdId`), merged into the payload. */
  ids: Record<string, string>;
}

const { CREATE, UPDATE, DELETE, PATCH } = OperationType;

const T = AdminWebhookEventType;

/**
 * The webhook event an admin change is sent as, or null for a change that
 * has none. Every admin write is already recorded through
 * EventsService.recordAdminEvent (the admin API interceptor, SCIM), so the
 * event is derived from what is recorded: the operation and the request
 * path, e.g. `POST /admin/realms/acme/users/{id}/groups/{groupId}` is
 * `group.member_added`. The members a SCIM group request adds or removes
 * are not in its path: the SCIM service passes them as `webhookEvents`
 * (RecordAdminEventParams).
 */
export function adminWebhookEvent(
  change: AdminChange,
): AdminWebhookEvent | null {
  const segments = change.resourcePath.split('/').filter((s) => s !== '');
  const lower = segments.map((s) => s.toLowerCase());
  const op = change.operationType;
  const created = change.createdId;

  // SCIM provisioning: /scim/v2/Users[/{id}]
  if (lower[0] === 'scim' && lower[2] === 'users') {
    const userId = segments[3] ?? created;
    const ids: Record<string, string> = userId ? { userId } : {};
    if (op === CREATE) return { eventType: T.USER_CREATED, ids };
    if (op === UPDATE || op === PATCH) {
      return { eventType: T.USER_UPDATED, ids };
    }
    if (op === DELETE) return { eventType: T.USER_DELETED, ids };
    return null;
  }

  // SCIM provisioning: /scim/v2/Groups[/{id}]
  if (lower[0] === 'scim' && lower[2] === 'groups') {
    const groupId = segments[3] ?? created;
    return groupEvent(op, groupId ? { groupId } : {});
  }

  if (lower[0] !== 'admin' || lower[1] !== 'realms' || segments.length < 3) {
    return null;
  }
  const rest = segments.slice(3);
  const word = lower.slice(3);
  const isUpdate = op === UPDATE || op === PATCH;

  if (rest.length === 0) {
    return isUpdate ? { eventType: T.REALM_UPDATED, ids: {} } : null;
  }

  if (word[0] === 'users') {
    if (rest.length === 1 && op === CREATE) {
      return {
        eventType: T.USER_CREATED,
        ids: created ? { userId: created } : {},
      };
    }
    const userId = rest[1];
    if (rest.length === 2) {
      if (isUpdate) return { eventType: T.USER_UPDATED, ids: { userId } };
      if (op === DELETE) return { eventType: T.USER_DELETED, ids: { userId } };
      return null;
    }
    if (word[2] === 'role-mappings') {
      const ids: Record<string, string> = { userId };
      if (word[3] === 'clients' && rest[4]) ids['clientId'] = rest[4];
      return roleEvent(op, ids);
    }
    if (word[2] === 'groups' && rest.length === 4) {
      const ids = { userId, groupId: rest[3] };
      if (op === CREATE || isUpdate) {
        return { eventType: T.GROUP_MEMBER_ADDED, ids };
      }
      if (op === DELETE) return { eventType: T.GROUP_MEMBER_REMOVED, ids };
    }
    return null;
  }

  if (word[0] === 'groups') {
    if (rest.length === 1 && op === CREATE) {
      return groupEvent(op, created ? { groupId: created } : {});
    }
    if (rest.length === 2 && op !== CREATE) {
      return groupEvent(op, { groupId: rest[1] });
    }
  }

  if (word[0] === 'groups' && word[2] === 'role-mappings') {
    const ids: Record<string, string> = { groupId: rest[1] };
    if (word[3] === 'clients' && rest[4]) ids['clientId'] = rest[4];
    return roleEvent(op, ids);
  }

  if (word[0] === 'clients') {
    if (rest.length === 1 && op === CREATE) {
      return {
        eventType: T.CLIENT_CREATED,
        ids: created ? { id: created } : {},
      };
    }
    if (rest.length === 2) {
      const ids = { clientId: rest[1] };
      if (isUpdate) return { eventType: T.CLIENT_UPDATED, ids };
      if (op === DELETE) return { eventType: T.CLIENT_DELETED, ids };
    }
  }

  return null;
}

function groupEvent(
  op: OperationTypeValue,
  ids: Record<string, string>,
): AdminWebhookEvent | null {
  if (op === CREATE) return { eventType: T.GROUP_CREATED, ids };
  if (op === UPDATE || op === PATCH) {
    return { eventType: T.GROUP_UPDATED, ids };
  }
  if (op === DELETE) return { eventType: T.GROUP_DELETED, ids };
  return null;
}

function roleEvent(
  op: OperationTypeValue,
  ids: Record<string, string>,
): AdminWebhookEvent | null {
  if (op === CREATE) return { eventType: T.ROLE_ASSIGNED, ids };
  if (op === DELETE) return { eventType: T.ROLE_REMOVED, ids };
  return null;
}
