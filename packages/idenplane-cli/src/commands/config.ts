import { Command } from 'commander';
import chalk from 'chalk';
import { requireAuth, resolveAuth } from '../config.js';
import { HttpClient } from '../http.js';
import { printResult, success } from '../output.js';
import type { AdminIdentity } from '../types.js';

/**
 * Registers `idenplane config show|validate` subcommands for inspecting the
 * effective CLI configuration and checking that the
 * configured server is reachable with valid credentials.
 */
export function registerConfigCommands(program: Command): void {
  const cfg = program.command('config').description('Manage CLI configuration');

  cfg
    .command('show')
    .description('Show effective configuration without credentials')
    .option('--json', 'Output as JSON')
    .action((opts) => {
      const auth = resolveAuth();
      if (!auth) {
        if (opts.json) printResult(null, opts);
        else console.log(chalk.yellow('No config found. Run `idenplane init` or `idenplane login` first.'));
        return;
      }
      const display: Record<string, unknown> = {
        source: auth.source,
        serverUrl: auth.serverUrl,
        defaultRealm: auth.defaultRealm ?? '(not set)',
      };
      if (auth.headers['x-admin-api-key']) display.apiKey = '<redacted>';
      if (auth.headers['Authorization']) display.accessToken = '<redacted>';
      if (auth.source === 'file') display.configFile = '~/.idenplane/config.json (credentials encrypted at rest)';
      printResult(display, opts);
    });

  cfg
    .command('validate')
    .description('Check if server is reachable and credentials are valid')
    .action(async () => {
      const auth = requireAuth();

      console.log(chalk.dim(`Connecting to ${auth.serverUrl}...`));

      try {
        const client = new HttpClient(auth);
        const me = await client.get<AdminIdentity>('/admin/auth/me');
        if (me.mfa?.required && !me.mfa.verified) {
          throw new Error('Admin MFA is required and this session has not verified it. Enrol MFA in the admin console if needed, then sign in again or use --api-key.');
        }
        success(`Server is reachable. Authenticated as:`);
        printResult(me, { json: false });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Config validation failed: ${msg}`);
      }
    });
}
