import type { HttpClient } from './http.js';
import type { GroupResponse } from './types.js';

export function listRealmGroups(client: HttpClient, realm: string): Promise<GroupResponse[]> {
  return client.get(`/admin/realms/${encodeURIComponent(realm)}/groups`);
}

export async function resolveRealmGroup(client: HttpClient, realm: string, reference: string): Promise<GroupResponse> {
  return resolveGroup(await listRealmGroups(client, realm), reference);
}

export function resolveGroup(groups: GroupResponse[], reference: string): GroupResponse {
  const byId = groups.find((group) => group.id === reference);
  if (byId) return byId;

  if (reference.startsWith('/')) {
    const groupsById = new Map(groups.map((group) => [group.id, group]));
    const matches = groups.filter((group) => groupPath(group, groupsById) === reference);
    if (matches.length > 1) {
      throw new Error(`Group path "${reference}" is ambiguous. Use the group ID.`);
    }
    if (matches.length === 1) return matches[0];
  }

  const byName = groups.filter((group) => group.name === reference);
  if (byName.length > 1) throw new Error(`Group name "${reference}" is ambiguous. Use the full path or group ID.`);
  if (byName.length === 1) return byName[0];
  throw new Error(`Group "${reference}" not found.`);
}

// The admin API returns a flat list with parent IDs.
function groupPath(group: GroupResponse, groupsById: Map<string, GroupResponse>): string | undefined {
  const names: string[] = [];
  const seen = new Set<string>();
  let current: GroupResponse | undefined = group;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.push(current.name);
    if (!current.parentId) return `/${names.reverse().join('/')}`;
    current = groupsById.get(current.parentId);
  }
}

export function userGroupPath(realm: string, userId: string, groupId: string): string {
  return `/admin/realms/${encodeURIComponent(realm)}/users/${encodeURIComponent(userId)}/groups/${encodeURIComponent(groupId)}`;
}
