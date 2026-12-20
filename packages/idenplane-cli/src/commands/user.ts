import { Command } from 'commander';
import { readFileSync } from 'fs';
import chalk from 'chalk';
import { HttpClient } from '../http.js';
import { listRealmGroups, resolveGroup, userGroupPath } from '../group-membership.js';
import { printJson, printResult, success, warn } from '../output.js';
import { confirmDelete, askPassword } from '../prompt.js';
import type { UserListResponse, UserResponse, BulkUserInput, BulkImportResult, GroupResponse } from '../types.js';
import { parseCsv, parseCsvBoolean } from '../csv.js';
import { resolveUser, userPath } from '../user-reference.js';

/**
 * Registers `idenplane user list|create|get|update|delete|set-password|bulk-import`
 * subcommands for managing users within a realm, including CSV/JSON
 * bulk-import with per-row validation and a `--dry-run` preview mode.
 */
export function registerUserCommands(program: Command): void {
  const user = program.command('user').description('Manage users');

  user
    .command('list')
    .description('List users in a realm')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--first <first>', 'Index of the first user to return (zero-based)', '0')
    .option('--max <max>', 'Max users to return (up to 1000)', '50')
    .option('--search <query>', 'Search by username, email, first name, or last name')
    .option('--json', 'Output as JSON')
    .action(async (opts) => {
      const client = new HttpClient();
      // The admin API pages with first/max.
      const query: Record<string, string> = {
        first: opts.first,
        max: opts.max,
      };
      if (opts.search) query.search = opts.search;
      const result = await client.get<UserListResponse>(
        `/admin/realms/${opts.realm}/users`,
        query,
      );
      if (!opts.json) {
        console.log(chalk.dim(`Total: ${result.total}`));
        printResult(result.users, opts);
      } else {
        printResult(result, opts);
      }
    });

  user
    .command('create <username>')
    .description('Create a user')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--email <email>', 'User email')
    .option('--first-name <firstName>', 'First name')
    .option('--last-name <lastName>', 'Last name')
    .option('--password <password>', 'Initial password')
    .option('--disabled', 'Create as disabled')
    .option('--json', 'Output as JSON')
    .action(async (username: string, opts) => {
      const client = new HttpClient();
      const body: Record<string, unknown> = { username };
      if (opts.email) body.email = opts.email;
      if (opts.firstName) body.firstName = opts.firstName;
      if (opts.lastName) body.lastName = opts.lastName;
      if (opts.password) body.password = opts.password;
      if (opts.disabled) body.enabled = false;
      const result = await client.post(`/admin/realms/${opts.realm}/users`, body);
      printResult(result, opts);
    });

  user
    .command('get <user>')
    .description('Get a user by username or ID')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--json', 'Output as JSON')
    .action(async (reference: string, opts) => {
      const client = new HttpClient();
      const result = await resolveUser(client, opts.realm, reference);
      printResult(result, opts);
    });

  user
    .command('update <user>')
    .description('Update a user by username or ID')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--email <email>', 'New email')
    .option('--first-name <firstName>', 'New first name')
    .option('--last-name <lastName>', 'New last name')
    .option('--enable', 'Enable the user')
    .option('--disable', 'Disable the user')
    .option('--json', 'Output as JSON')
    .action(async (reference: string, opts) => {
      const client = new HttpClient();
      const { id } = await resolveUser(client, opts.realm, reference);
      const body: Record<string, unknown> = {};
      if (opts.email) body.email = opts.email;
      if (opts.firstName) body.firstName = opts.firstName;
      if (opts.lastName) body.lastName = opts.lastName;
      if (opts.enable) body.enabled = true;
      if (opts.disable) body.enabled = false;
      const result = await client.put(userPath(opts.realm, id), body);
      printResult(result, opts);
    });

  user
    .command('delete <user>')
    .description('Delete a user by username or ID')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--yes', 'Skip confirmation prompt')
    .action(async (reference: string, opts) => {
      if (!opts.yes) {
        const ok = await confirmDelete(`Delete user "${reference}"?`);
        if (!ok) {
          console.log('Aborted.');
          return;
        }
      }
      const client = new HttpClient();
      const { id } = await resolveUser(client, opts.realm, reference);
      await client.delete(userPath(opts.realm, id));
      success(`User "${reference}" deleted.`);
    });

  user
    .command('set-password <user>')
    .description('Set a user password by username or ID')
    .requiredOption('--realm <realm>', 'Realm name')
    .option('--password <password>', 'New password (will prompt if not provided)')
    .action(async (reference: string, opts) => {
      const password = opts.password || (await askPassword('New password: '));
      const client = new HttpClient();
      const { id } = await resolveUser(client, opts.realm, reference);
      await client.put(`${userPath(opts.realm, id)}/reset-password`, { password });
      success(`Password updated for user "${reference}".`);
    });

  user
    .command('bulk-import')
    .description('Import users from a CSV or JSON file')
    .requiredOption('--realm <realm>', 'Realm name')
    .requiredOption('--file <file>', 'Path to CSV or JSON file')
    .option('--dry-run', 'Validate rows and referenced groups without importing')
    .option('--json', 'Output result as JSON')
    .action(async (opts) => {
      const file: string = opts.file;
      const realm: string = opts.realm;
      const usersPath = `/admin/realms/${encodeURIComponent(realm)}/users`;
      const isDryRun: boolean = Boolean(opts.dryRun);

      // Parse file
      const isCsv = file.endsWith('.csv');
      if (!isCsv && !file.endsWith('.json')) {
        throw new Error('Unsupported file format. Use .json or .csv');
      }
      let raw: string;
      try {
        raw = readFileSync(file, 'utf-8');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Error: could not read file "${file}": ${msg}`);
      }
      let users: Array<BulkUserInput | Record<string, string>>;
      if (isCsv) {
        users = parseCsv(raw);
      } else {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`Error: could not parse JSON file "${file}": ${msg}`);
        }
        if (!Array.isArray(parsed)) {
          throw new Error(`Error: JSON file "${file}" must contain an array of user objects.`);
        }
        users = parsed;
      }

      if (!opts.json) console.log(chalk.dim(`Parsed ${users.length} user(s) from ${file}`));

      // Validate
      const validationErrors: Array<{ row: number; username?: string; error: string }> = [];
      const valid: Array<{ user: BulkUserInput; row: number; groups: GroupResponse[] }> = [];
      let client: HttpClient | undefined;
      let realmGroups: Promise<GroupResponse[]> | undefined;

      for (let i = 0; i < users.length; i++) {
        const u = users[i];
        const rowNum = i + 1;
        if (typeof u?.username !== 'string' || u.username.trim() === '') {
          validationErrors.push({ row: rowNum, error: 'Missing or empty "username" field' });
          continue;
        }
        if (u.email !== undefined && typeof u.email !== 'string') {
          validationErrors.push({ row: rowNum, username: u.username, error: 'Invalid "email" field' });
          continue;
        }
        try {
          const user: BulkUserInput = {
            ...u,
            username: u.username,
            enabled: parseBoolean('enabled', u.enabled, isCsv),
            emailVerified: parseBoolean('emailVerified', u.emailVerified, isCsv),
            temporary: parseBoolean('temporary', u.temporary, isCsv),
          };
          const references = parseGroupReferences(u.groups);
          const groups = new Map<string, GroupResponse>();
          if (references.length > 0) {
            client ??= new HttpClient();
            const available = await (realmGroups ??= listRealmGroups(client, realm));
            for (const reference of references) {
              const group = resolveGroup(available, reference);
              groups.set(group.id, group);
            }
          }
          valid.push({ user, row: rowNum, groups: [...groups.values()] });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          validationErrors.push({ row: rowNum, username: u.username, error: msg });
        }
      }

      if (!opts.json && validationErrors.length > 0) {
        console.log(chalk.yellow(`\nValidation errors (${validationErrors.length}):`));
        for (const e of validationErrors) {
          const loc = e.username ? `row ${e.row} (${e.username})` : `row ${e.row}`;
          console.log(chalk.red(`  ${loc}: ${e.error}`));
        }
      }

      if (isDryRun) {
        if (opts.json) {
          printJson({ dryRun: true, valid: valid.length, invalid: validationErrors.length, errors: validationErrors });
        } else {
          console.log(chalk.dim(`\nDry run complete. ${valid.length} valid, ${validationErrors.length} invalid.`));
        }
        if (validationErrors.length > 0) process.exitCode = 1;
        return;
      }

      if (valid.length === 0 && !opts.json) {
        console.log(chalk.yellow('No valid users to import.'));
      }

      // Import with progress
      const result: BulkImportResult = {
        imported: 0,
        failed: validationErrors.length,
        errors: [...validationErrors],
      };

      for (let i = 0; i < valid.length; i++) {
        client ??= new HttpClient();
        const { user: u, row, groups } = valid[i];
        if (!opts.json) {
          const pct = Math.round(((i + 1) / valid.length) * 100);
          process.stdout.write(`\r${chalk.dim(`Importing... ${i + 1}/${valid.length} (${pct}%)`)}  `);
        }
        try {
          const body: Record<string, unknown> = { username: u.username };
          if (u.email) body.email = u.email;
          if (u.firstName) body.firstName = u.firstName;
          if (u.lastName) body.lastName = u.lastName;
          if (u.password) body.password = u.password;
          if (u.enabled !== undefined) body.enabled = u.enabled;
          if (u.emailVerified !== undefined) body.emailVerified = u.emailVerified;
          if (u.temporary !== undefined) body.temporary = u.temporary;
          const created = await client.post<UserResponse>(usersPath, body);
          const membershipErrors: string[] = [];
          for (const group of groups) {
            try {
              await client.put(userGroupPath(realm, created.id, group.id));
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : String(err);
              membershipErrors.push(`"${group.name}": ${msg}`);
            }
          }
          if (membershipErrors.length > 0) {
            throw new Error(`User created, but group assignment failed for ${membershipErrors.join('; ')}`);
          }
          result.imported++;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          result.failed++;
          result.errors.push({ row, username: u.username, error: msg });
        }
      }
      if (!opts.json && valid.length > 0) process.stdout.write('\n');

      if (opts.json) {
        printJson(result);
      } else {
        console.log(`\n${chalk.green('Imported:')} ${result.imported}`);
        if (result.failed > 0) {
          warn(`Failed: ${result.failed}`);
          for (const e of result.errors) {
            const loc = e.username ? `row ${e.row} (${e.username})` : `row ${e.row}`;
            console.log(chalk.red(`  ${loc}: ${e.error}`));
          }
        } else if (result.imported > 0) {
          success(`All ${result.imported} user(s) imported successfully.`);
        }
      }
      if (result.failed > 0) process.exitCode = 1;
    });
}

function parseBoolean(field: string, value: unknown, isCsv: boolean): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') return value;
  if (isCsv && typeof value === 'string') return parseCsvBoolean(field, value);
  throw new Error(`Invalid "${field}" field. Expected a boolean.`);
}

function parseGroupReferences(groups: BulkUserInput['groups']): string[] {
  if (groups === undefined) return [];
  const references = typeof groups === 'string' ? groups.split(';') : groups;
  if (!Array.isArray(references) || references.some((reference) => typeof reference !== 'string')) {
    throw new Error('Invalid "groups" field. Use a string with semicolons between groups or an array of strings.');
  }
  return references.map((reference) => reference.trim()).filter(Boolean);
}
