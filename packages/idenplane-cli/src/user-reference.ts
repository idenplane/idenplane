import { HttpError, type HttpClient } from './http.js';
import type { UserListResponse, UserResponse } from './types.js';

export function userPath(realm: string, id: string): string {
  return `/admin/realms/${encodeURIComponent(realm)}/users/${encodeURIComponent(id)}`;
}

export async function resolveUser(client: HttpClient, realm: string, reference: string): Promise<UserResponse> {
  if (!reference) throw new Error('Provide a username or user ID.');
  // A URL normalizes dot segments. These references can still be usernames.
  if (reference !== '.' && reference !== '..') {
    try {
      return await client.get<UserResponse>(userPath(realm, reference));
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
  }

  const usersPath = `/admin/realms/${encodeURIComponent(realm)}/users`;
  let first = 0;
  while (true) {
    // The server's exact filter ignores case, but usernames can differ by case.
    const { users, total } = await client.get<UserListResponse>(usersPath, {
      username: reference,
      exact: 'true',
      first: String(first),
      max: '50',
    });
    const found = users.find((user) => user.username === reference);
    if (found) return found;
    first += users.length;
    if (users.length === 0 || first >= total) break;
  }
  throw new Error(`User "${reference}" not found.`);
}
