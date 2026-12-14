import { z } from 'zod';
import type { IdenplaneClient } from '../client.js';
import type { ToolGate } from '../access.js';
import { pathSegment } from '../schemas.js';

const SessionSchema = z.object({
  id: z.string(),
  type: z.enum(['oauth', 'sso']),
  userId: z.string(),
  username: z.string(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
});

/** An active login session, inferred from {@link SessionSchema}. */
export type Session = z.infer<typeof SessionSchema>;

/**
 * Registers session MCP tools through `gate`, each with the admin
 * permission it needs (a tool the key lacks a permission for is not offered):
 *
 * - `list_active_sessions` (read-only) — List active login sessions in a realm,
 *   optionally filtered to a specific user.
 * - `revoke_session` (`[DESTRUCTIVE]`) — Revoke (terminate) a specific active
 *   session by ID, logging that user out immediately.
 * - `revoke_user_sessions` (`[DESTRUCTIVE]`) — Revoke all sessions for a user.
 */
export function registerSessionTools(gate: ToolGate, client: IdenplaneClient): void {
  gate.needs('sessions:read').registerTool(
    'list_active_sessions',
    {
      annotations: { title: 'List active sessions', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        'List all active login sessions in a realm. Optionally filter to sessions for a specific user.',
      inputSchema: {
        realmName: pathSegment('Realm to query sessions from'),
        userId: pathSegment('If set, only return sessions for this user ID').optional(),
      },
    },
    async ({ realmName, userId }) => {
      const path =
        userId !== undefined
          ? `/admin/realms/${realmName}/users/${userId}/sessions`
          : `/admin/realms/${realmName}/sessions`;
      const sessions = await client.get<Session[]>(path);
      return {
        content: [{ type: 'text', text: JSON.stringify(sessions, null, 2) }],
      };
    },
  );

  gate.needs('sessions:write').registerTool(
    'revoke_session',
    {
      annotations: { title: 'Revoke session', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        '[DESTRUCTIVE] Revoke (terminate) a specific active session by its session ID. The user will be logged out of that session immediately.',
      inputSchema: {
        realmName: pathSegment('Realm the session belongs to'),
        sessionId: pathSegment('Session ID to revoke'),
      },
    },
    async ({ realmName, sessionId }) => {
      await client.delete(`/admin/realms/${realmName}/sessions/${sessionId}`);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ revoked: true, sessionId }, null, 2),
          },
        ],
      };
    },
  );

  gate.needs('sessions:write').registerTool(
    'revoke_user_sessions',
    {
      annotations: { title: 'Revoke all user sessions', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: '[DESTRUCTIVE] Revoke all sessions for a user, logging them out everywhere.',
      inputSchema: {
        realmName: pathSegment('Realm the user belongs to'),
        userId: pathSegment('User ID (UUID)'),
      },
    },
    async ({ realmName, userId }) => {
      await client.delete(`/admin/realms/${realmName}/users/${userId}/sessions`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ revoked: true, userId }, null, 2) }],
      };
    },
  );
}
