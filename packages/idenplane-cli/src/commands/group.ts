import { Command } from 'commander';
import { HttpClient } from '../http.js';
import { listRealmGroups, resolveRealmGroup, userGroupPath } from '../group-membership.js';
import { printResult, success } from '../output.js';
import { confirmDelete } from '../prompt.js';
import { resolveUser } from '../user-reference.js';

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
    .option('--parent <group>', 'Parent group name, path, or ID (for nested groups)')
    .option('--json', 'Output as JSON')
    .action(async (name: string, opts) => {
      const client = new HttpClient();
      const body: Record<string, unknown> = { name };
      if (opts.parent) body.parentId = (await resolveRealmGroup(client, opts.realm, opts.parent)).id;
      const result = await client.post(`/admin/realms/${encodeURIComponent(opts.realm)}/groups`, body);
      printResult(result, opts);
    });

  group
    .command('get <group>')
    .description('Get group details by name, path, or ID')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--json', 'Output as JSON')
    .action(async (reference: string, opts) => {
      const client = new HttpClient();
      const { id } = await resolveRealmGroup(client, opts.realm, reference);
      const result = await client.get(`/admin/realms/${encodeURIComponent(opts.realm)}/groups/${encodeURIComponent(id)}`);
      printResult(result, opts);
    });

  group
    .command('update <group>')
    .description('Update a group by name, path, or ID')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--name <name>', 'New group name')
    .option('--json', 'Output as JSON')
    .action(async (reference: string, opts) => {
      const client = new HttpClient();
      const { id } = await resolveRealmGroup(client, opts.realm, reference);
      const body: Record<string, unknown> = {};
      if (opts.name) body.name = opts.name;
      const result = await client.put(`/admin/realms/${encodeURIComponent(opts.realm)}/groups/${encodeURIComponent(id)}`, body);
      printResult(result, opts);
    });

  group
    .command('delete <group>')
    .description('Delete a group by name, path, or ID')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--yes', 'Skip confirmation prompt')
    .action(async (reference: string, opts) => {
      if (!opts.yes) {
        const ok = await confirmDelete(`Delete group "${reference}"?`);
        if (!ok) {
          console.log('Aborted.');
          return;
        }
      }
      const client = new HttpClient();
      const { id } = await resolveRealmGroup(client, opts.realm, reference);
      await client.delete(`/admin/realms/${encodeURIComponent(opts.realm)}/groups/${encodeURIComponent(id)}`);
      success(`Group "${reference}" deleted.`);
    });

  group
    .command('add-member <group> <user>')
    .description('Add a user (username or ID) to a group (name, ID, or path)')
    .requiredOption('--realm <realm>', 'Realm name')
    .action(async (reference: string, user: string, opts) => {
      const client = new HttpClient();
      const target = await resolveRealmGroup(client, opts.realm, reference);
      const { id } = await resolveUser(client, opts.realm, user);
      await client.put(userGroupPath(opts.realm, id, target.id));
      success(`User "${user}" added to group "${reference}".`);
    });

  group
    .command('remove-member <group> <user>')
    .description('Remove a user (username or ID) from a group (name, ID, or path)')
    .requiredOption('--realm <realm>', 'Realm name')
    .action(async (reference: string, user: string, opts) => {
      const client = new HttpClient();
      const target = await resolveRealmGroup(client, opts.realm, reference);
      const { id } = await resolveUser(client, opts.realm, user);
      await client.delete(userGroupPath(opts.realm, id, target.id));
      success(`User "${user}" removed from group "${reference}".`);
    });

  group
    .command('members <group>')
    .description('List direct members of a group (name, ID, or path)')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--json', 'Output as JSON')
    .action(async (reference: string, opts) => {
      const client = new HttpClient();
      const target = await resolveRealmGroup(client, opts.realm, reference);
      const realm = encodeURIComponent(opts.realm);
      const result = await client.get(`/admin/realms/${realm}/groups/${encodeURIComponent(target.id)}/members`);
      printResult(result, opts);
    });
}
