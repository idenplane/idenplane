import { Command } from 'commander';
import chalk from 'chalk';
import { saveConfig, clearConfig, requireAuth } from '../config.js';
import { ask, askPassword } from '../prompt.js';
import { printResult, success } from '../output.js';
import { createHttpClient, HttpClient } from '../http.js';
import { adminLogin, AdminLoginError } from '../admin-login.js';
import type { AdminIdentity } from '../types.js';

/**
 * Registers the top-level `idenplane login|logout|whoami` commands for
 * authenticating the CLI against an Idenplane server (username/password or
 * a static `--api-key`), clearing saved credentials, and inspecting the
 * currently authenticated identity.
 */
export function registerAuthCommands(program: Command): void {
  program
    .command('login')
    .description('Authenticate with an Idenplane server')
    .option('--server <url>', 'Server URL')
    .option('--username <username>', 'Admin username')
    .option('--password <password>', 'Admin password')
    .option('--api-key <key>', 'Use static API key instead of username/password')
    .action(async (opts) => {
      const serverUrl = (opts.server || (await ask('Server URL: '))).replace(/\/$/, '');

      if (opts.apiKey) {
        const config = { serverUrl, accessToken: '', apiKey: opts.apiKey };
        await createHttpClient(config).get('/admin/auth/me');
        saveConfig(config);
        success(`Authenticated to ${serverUrl} via API key`);
        return;
      }

      const username = opts.username || (await ask('Username: '));
      const password = opts.password || (await askPassword('Password: '));

      let data;
      try {
        data = await adminLogin(serverUrl, username, password, ask);
      } catch (err: unknown) {
        if (err instanceof AdminLoginError) {
          throw new Error(chalk.red(`Login failed: ${err.message}`));
        }
        throw err;
      }
      if (data.mfa_enrolment_required) {
        throw new Error(
          'Login failed: this server requires admin MFA. Enrol MFA in the admin console or use --api-key.',
        );
      }
      if (!data.access_token) throw new Error('Login failed: the server did not return an access token.');
      saveConfig({ serverUrl, accessToken: data.access_token });
      success(`Logged in to ${serverUrl} as ${username}`);
    });

  program
    .command('logout')
    .description('Clear saved credentials')
    .action(() => {
      clearConfig();
      success('Logged out. Credentials cleared.');
    });

  program
    .command('whoami')
    .description('Show current authenticated user info')
    .option('--json', 'Output as JSON')
    .action(async (opts) => {
      const auth = requireAuth();
      const me = await new HttpClient(auth).get<AdminIdentity>('/admin/auth/me');
      if (!opts.json && (me.kind === 'api-key' || auth.headers['x-admin-api-key'])) {
        const { username: _username, mfa: _mfa, ...details } = me;
        printResult({ identity: 'API key', ...details }, opts);
      } else {
        printResult(me, opts);
      }
    });
}
