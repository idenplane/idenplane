import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { pathSegment } from '../schemas.js';

const LoginEventSchema = z.object({
  id: z.string(),
  type: z.string(),
  realmId: z.string(),
  clientId: z.string().nullable(),
  userId: z.string().nullable(),
  sessionId: z.string().nullable(),
  ipAddress: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  details: z.unknown(),
});

const AdminEventSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  realmId: z.string(),
  adminUserId: z.string(),
  actorName: z.string().nullable().optional(),
  operationType: z.string(),
  resourceType: z.string(),
  resourcePath: z.string(),
  representation: z.unknown(),
  ipAddress: z.string().nullable(),
  seq: z.number().nullable(),
  prevHash: z.string().nullable(),
  hash: z.string().nullable(),
});

/** A user-facing login/auth event, inferred from {@link LoginEventSchema}. */
export type LoginEvent = z.infer<typeof LoginEventSchema>;
/** An admin API operation event, inferred from {@link AdminEventSchema}. */
export type AdminEvent = z.infer<typeof AdminEventSchema>;

/**
 * Registers audit/event-log MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * - `query_audit_events` (read-only) — Query a realm's login events and/or
 *   admin operation events, with optional filtering by user ID, event type,
 *   and time window.
 */
export function registerAuditTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs('events:read').registerTool(
    'query_audit_events',
    {
      annotations: { title: 'Query audit events', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'Query audit/event logs for a realm. Supports filtering by user, event type, and time window. Returns both user-facing login events and admin operation events.',
      inputSchema: {
        realmName: pathSegment('Realm to query events from'),
        kind: z
          .enum(['login', 'admin', 'both'])
          .optional()
          .default('both')
          .describe('Type of events to retrieve: "login" (user auth events), "admin" (admin API operations), or "both" (default)'),
        userId: z.string().optional().describe('Filter to events for a specific user ID'),
        type: z
          .string()
          .optional()
          .describe(
            'Filter login events by event type (e.g. LOGIN, LOGOUT, LOGIN_ERROR, REGISTER, UPDATE_PASSWORD)',
          ),
        dateFrom: z
          .string()
          .optional()
          .describe('Start of time window in ISO 8601 format (e.g. 2024-01-01T00:00:00Z)'),
        dateTo: z
          .string()
          .optional()
          .describe('End of time window in ISO 8601 format (e.g. 2024-12-31T23:59:59Z)'),
        limit: z
          .number()
          .int()
          .positive()
          .max(1000)
          .optional()
          .default(50)
          .describe('Max events to return per category (default: 50, up to 1000)'),
      },
    },
    async ({ realmName, kind, userId, type, dateFrom, dateTo, limit }) => {
      const effectiveKind = kind ?? 'both';
      const maxResults = String(limit ?? 50);

      const results: { loginEvents?: LoginEvent[]; adminEvents?: AdminEvent[] } = {};

      if (effectiveKind === 'login' || effectiveKind === 'both') {
        const query: Record<string, string | undefined> = {
          max: maxResults,
          userId,
          type,
          dateFrom,
          dateTo,
        };
        results['loginEvents'] = await client.get<LoginEvent[]>(
          `/admin/realms/${realmName}/events`,
          query,
        );
      }

      if (effectiveKind === 'admin' || effectiveKind === 'both') {
        const query: Record<string, string | undefined> = {
          max: maxResults,
          dateFrom,
          dateTo,
        };
        results['adminEvents'] = await client.get<AdminEvent[]>(
          `/admin/realms/${realmName}/admin-events`,
          query,
        );
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(results, null, 2) }],
      };
    },
  );
}
