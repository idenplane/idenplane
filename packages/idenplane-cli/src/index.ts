import { Command } from 'commander';
import { createRequire } from 'module';
import { printJson, reportError } from './output.js';
import { registerAuthCommands } from './commands/auth.js';
import { registerRealmCommands } from './commands/realm.js';
import { registerUserCommands } from './commands/user.js';
import { registerClientCommands } from './commands/client.js';
import { registerRoleCommands } from './commands/role.js';
import { registerGroupCommands } from './commands/group.js';
import { registerInitCommand } from './commands/init.js';
import { registerConfigCommands } from './commands/config.js';
import { registerCompletionCommand } from './commands/completion.js';
import { registerUpgradeCommand } from './commands/upgrade.js';
import { registerUpgradeStatusCommand } from './commands/upgrade-status.js';
import { registerMigrateCommand } from './commands/migrate.js';
import { registerPluginsCommand } from './commands/plugins.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

const program = new Command();

// Commander can reject a missing argument or option before running preAction.
// Check the parsed options so a literal "--json" argument is never mistaken for a flag.
function jsonRequested(command: Command): boolean {
  return Boolean(command.opts().json) || command.commands.some(jsonRequested);
}

program
  .name('idenplane')
  .description('CLI for managing an Idenplane IAM server')
  .version(version)
  .configureOutput({
    outputError(message, write) {
      write(message);
      if (jsonRequested(program)) printJson({ error: message.trim() });
    },
  });

registerAuthCommands(program);
registerRealmCommands(program);
registerUserCommands(program);
registerClientCommands(program);
registerRoleCommands(program);
registerGroupCommands(program);
registerInitCommand(program);
registerConfigCommands(program);
registerCompletionCommand(program);
registerUpgradeCommand(program);
registerUpgradeStatusCommand(program);
registerMigrateCommand(program);
registerPluginsCommand(program);

program.parseAsync(process.argv).catch((error) => reportError(error, jsonRequested(program)));
