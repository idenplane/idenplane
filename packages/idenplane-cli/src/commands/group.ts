import { Command } from 'commander';
import { HttpClient, HttpError } from '../http.js';
import { listRealmGroups, resolveGroup, userGroupPath } from '../group-membership.js';
import { printResult, success } from '../output.js';
import { confirm } from '../prompt.js';
import type { UserListResponse, UserResponse } from '../types.js';

/**
 * Registers group CRUD and membership commands within a realm.
 */
export function registerGroupCommands(program: Command): void {
  const group = program.command('group').description('Manage groups');

  group
    .command('list')
    .description('List groups in a realm')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--search <query>', 'Search by group name')
    .option('--json', 'Output as JSON')
    .action(async (opts) => {
      const client = new HttpClient();
      const groups = await listRealmGroups(client, opts.realm);
      const search = opts.search?.toLowerCase();
      const result = search ? groups.filter(({ name }) => name.toLowerCase().includes(search)) : groups;
      printResult(result, opts);
    });

  group
    .command('create <name>')
    .description('Create a group')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--parent <parentId>', 'Parent group ID (for nested groups)')
    .option('--json', 'Output as JSON')
    .action(async (name: string, opts) => {
      const client = new HttpClient();
      const body: Record<string, unknown> = { name };
      if (opts.parent) body.parentId = opts.parent;
      const result = await client.post(`/admin/realms/${opts.realm}/groups`, body);
      printResult(result, opts);
    });

  group
    .command('get <id>')
    .description('Get group details')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--json', 'Output as JSON')
    .action(async (id: string, opts) => {
      const client = new HttpClient();
      const result = await client.get(`/admin/realms/${opts.realm}/groups/${id}`);
      printResult(result, opts);
    });

  group
    .command('update <id>')
    .description('Update a group')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--name <name>', 'New group name')
    .option('--json', 'Output as JSON')
    .action(async (id: string, opts) => {
      const client = new HttpClient();
      const body: Record<string, unknown> = {};
      if (opts.name) body.name = opts.name;
      const result = await client.put(`/admin/realms/${opts.realm}/groups/${id}`, body);
      printResult(result, opts);
    });

  group
    .command('delete <id>')
    .description('Delete a group')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--yes', 'Skip confirmation prompt')
    .action(async (id: string, opts) => {
      if (!opts.yes) {
        const ok = await confirm(`Delete group "${id}"?`);
        if (!ok) {
          console.log('Aborted.');
          return;
        }
      }
      const client = new HttpClient();
      await client.delete(`/admin/realms/${opts.realm}/groups/${id}`);
      success(`Group "${id}" deleted.`);
    });

  group
    .command('add-member <group> <user>')
    .description('Add a user (username or ID) to a group (name, ID, or path)')
    .requiredOption('--realm <realm>', 'Realm name')
    .action(async (reference: string, user: string, opts) => {
      const client = new HttpClient();
      const target = resolveGroup(await listRealmGroups(client, opts.realm), reference);
      const userId = await resolveUserId(client, opts.realm, user);
      await client.put(userGroupPath(opts.realm, userId, target.id));
      success(`User "${user}" added to group "${reference}".`);
    });

  group
    .command('remove-member <group> <user>')
    .description('Remove a user (username or ID) from a group (name, ID, or path)')
    .requiredOption('--realm <realm>', 'Realm name')
    .action(async (reference: string, user: string, opts) => {
      const client = new HttpClient();
      const target = resolveGroup(await listRealmGroups(client, opts.realm), reference);
      const userId = await resolveUserId(client, opts.realm, user);
      await client.delete(userGroupPath(opts.realm, userId, target.id));
      success(`User "${user}" removed from group "${reference}".`);
    });

  group
    .command('members <group>')
    .description('List direct members of a group (name, ID, or path)')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--json', 'Output as JSON')
    .action(async (reference: string, opts) => {
      const client = new HttpClient();
      const target = resolveGroup(await listRealmGroups(client, opts.realm), reference);
      const realm = encodeURIComponent(opts.realm);
      const result = await client.get(`/admin/realms/${realm}/groups/${encodeURIComponent(target.id)}/members`);
      printResult(result, opts);
    });
}

async function resolveUserId(client: HttpClient, realm: string, reference: string): Promise<string> {
  if (!reference) throw new Error('Provide a username or user ID.');
  const usersPath = `/admin/realms/${encodeURIComponent(realm)}/users`;
  // A URL normalizes dot segments. These references can still be usernames.
  if (reference !== '.' && reference !== '..') {
    try {
      const user = await client.get<UserResponse>(`${usersPath}/${encodeURIComponent(reference)}`);
      return user.id;
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
  }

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
    if (found) return found.id;
    first += users.length;
    if (users.length === 0 || first >= total) break;
  }
  throw new Error(`User "${reference}" not found.`);
}
