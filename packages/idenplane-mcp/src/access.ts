import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ApiError, type IdenplaneClient } from './client.js';

/**
 * An Idenplane admin permission, `<resource>:read` or `<resource>:write`
 * (see the server's docs/docs/security/scoped-admin-api-keys.md). A write
 * includes the read of the same resource.
 */
export type Permission = `${string}:${'read' | 'write'}`;

/** What the configured admin key may do, as the server reports it. */
export interface KeyAccess {
  /** Every permission the key holds (`:write` already implies `:read`). */
  permissions: ReadonlySet<string>;
  /** Only tools that read are offered, whatever the key holds. */
  readOnly: boolean;
  allRealms: boolean;
  /** Where the permissions came from, for the startup log line. */
  source: 'server' | 'legacy-server';
  /** The scoped key's name, when it is one. */
  keyName?: string;
}

/** `GET /admin/auth/permissions`: who am I, in permissions. */
interface PermissionsResponse {
  scoped: boolean;
  apiKey: { name: string } | null;
  permissions: string[];
  allRealms: boolean;
}

/** Every permission a pre-0.24.0 server's full-access key amounts to. */
const LEGACY_FULL_ACCESS: readonly Permission[] = [
  'realms:write',
  'users:write',
  'groups:write',
  'roles:write',
  'clients:write',
  'sessions:write',
  'events:write',
];

/** `true`, `1` or `yes` (any case). */
export function envFlag(value: string | undefined): boolean {
  return ['true', '1', 'yes'].includes((value ?? '').trim().toLowerCase());
}

/** Delegated callers require an explicit permissions response, even on a 404. */
export async function loadAccess(client: IdenplaneClient, readOnly: boolean): Promise<KeyAccess> {
  const res = await client.get<PermissionsResponse>('/admin/auth/permissions');
  return {
    permissions: new Set(res.permissions),
    readOnly,
    allRealms: res.allRealms,
    source: 'server',
    keyName: res.scoped ? res.apiKey?.name : undefined,
  };
}

/**
 * Reads the key's own permissions from the server, once at startup.
 *
 * A server older than 0.24.0 has no such endpoint (404): its only admin key
 * is the full-access `ADMIN_API_KEY`, so every tool is offered. Any other
 * failure (a wrong or revoked key, an unreachable server) is fatal: the
 * server does not start rather than guessing.
 */
export async function loadKeyAccess(
  client: IdenplaneClient,
  readOnly: boolean,
): Promise<KeyAccess> {
  try {
    return await loadAccess(client, readOnly);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return { permissions: new Set(LEGACY_FULL_ACCESS), readOnly, allRealms: true, source: 'legacy-server' };
    }
    throw new Error(
      `Could not read the admin key's permissions from /admin/auth/permissions: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/** `:write` includes `:read` of the same resource. */
export function holds(held: ReadonlySet<string>, permission: Permission): boolean {
  if (held.has(permission)) return true;
  const [resource, access] = permission.split(':');
  return access === 'read' && held.has(`${resource}:write`);
}

/**
 * Decides which tools exist. Each tool declares the permissions it needs
 * where it is registered:
 *
 *     gate.needs('users:read').registerTool('list_users', ...)
 *
 * `needs` returns the real server when the key holds every permission (and,
 * in read-only mode, they are all reads); otherwise a detached server nothing
 * ever lists, so the tool is absent from `tools/list` and cannot be called.
 * The admin API still checks every call: hiding a tool is for the agent's
 * sake, not the enforcement.
 */
export class ToolGate {
  private readonly hidden = new McpServer({ name: 'idenplane-mcp-hidden', version: '0.0.0' });

  constructor(
    private readonly server: McpServer,
    private readonly access: KeyAccess,
  ) {}

  allows(permissions: readonly Permission[]): boolean {
    if (this.access.readOnly && permissions.some((p) => !p.endsWith(':read'))) {
      return false;
    }
    return permissions.every((p) => holds(this.access.permissions, p));
  }

  /** The server to register a tool on that needs these permissions. */
  needs(...permissions: Permission[]): McpServer {
    return this.allows(permissions) ? this.server : this.hidden;
  }

  needsAllRealms(...permissions: Permission[]): McpServer {
    return this.access.allRealms ? this.needs(...permissions) : this.hidden;
  }
}
