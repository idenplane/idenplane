import { Command } from 'commander';
import chalk from 'chalk';

const BASH_COMPLETION = `
# idenplane bash completion
_idenplane_completion() {
  local cur prev words cword
  _init_completion || return

  local commands="login logout whoami init realm user client role group config completion upgrade migrate plugins"
  local realm_cmds="list create get update delete export import"
  local user_cmds="list create get update delete set-password bulk-import"
  local client_cmds="list create get update delete rotate-secret"
  local role_cmds="list create get update delete assign unassign remove"
  local group_cmds="list create get update delete add-member remove-member members"
  local config_cmds="show validate"
  local completion_cmds="bash zsh fish"
  local plugins_cmds="hash"

  case "\${words[1]}" in
    realm)
      COMPREPLY=( $(compgen -W "\${realm_cmds}" -- "\${cur}") )
      return ;;
    user)
      COMPREPLY=( $(compgen -W "\${user_cmds}" -- "\${cur}") )
      return ;;
    client)
      COMPREPLY=( $(compgen -W "\${client_cmds}" -- "\${cur}") )
      return ;;
    role)
      COMPREPLY=( $(compgen -W "\${role_cmds}" -- "\${cur}") )
      return ;;
    group)
      COMPREPLY=( $(compgen -W "\${group_cmds}" -- "\${cur}") )
      return ;;
    config)
      COMPREPLY=( $(compgen -W "\${config_cmds}" -- "\${cur}") )
      return ;;
    completion)
      COMPREPLY=( $(compgen -W "\${completion_cmds}" -- "\${cur}") )
      return ;;
    plugins)
      COMPREPLY=( $(compgen -W "\${plugins_cmds}" -- "\${cur}") )
      return ;;
    *)
      COMPREPLY=( $(compgen -W "\${commands}" -- "\${cur}") )
      return ;;
  esac
}

complete -F _idenplane_completion idenplane
`;

const ZSH_COMPLETION = `
#compdef idenplane

_idenplane() {
  local state line
  typeset -A opt_args

  _arguments \\
    '1: :->command' \\
    '*: :->args'

  case \$state in
    command)
      local commands
      commands=(
        'login:Authenticate with an Idenplane server'
        'logout:Clear saved credentials'
        'whoami:Show current authenticated user info'
        'init:Interactive setup wizard'
        'realm:Manage realms'
        'user:Manage users'
        'client:Manage clients'
        'role:Manage roles'
        'group:Manage groups'
        'config:Manage CLI configuration'
        'completion:Output shell completion script'
        'upgrade:Upgrade the Idenplane server to a new version'
        'migrate:Migrate users and configuration from another IdP'
        'plugins:Work with server plugins on this machine'
      )
      _describe 'command' commands
      ;;
    args)
      case \$line[1] in
        realm)
          local sub=(list create get update delete export import)
          _describe 'subcommand' sub ;;
        user)
          local sub=(list create get update delete set-password bulk-import)
          _describe 'subcommand' sub ;;
        client)
          local sub=(list create get update delete rotate-secret)
          _describe 'subcommand' sub ;;
        role)
          local sub=(list create get update delete assign unassign)
          _describe 'subcommand' sub ;;
        group)
          local sub=(list create get update delete add-member remove-member members)
          _describe 'subcommand' sub ;;
        config)
          local sub=(show validate)
          _describe 'subcommand' sub ;;
        completion)
          local sub=(bash zsh fish)
          _describe 'shell' sub ;;
        plugins)
          local sub=(hash)
          _describe 'subcommand' sub ;;
      esac
      ;;
  esac
}

_idenplane
`;

const FISH_COMPLETION = `
# idenplane fish completion

set -l idenplane_commands login logout whoami init realm user client role group config completion upgrade migrate plugins

complete -c idenplane -f -n '__fish_use_subcommand' -a login       -d 'Authenticate with an Idenplane server'
complete -c idenplane -f -n '__fish_use_subcommand' -a logout      -d 'Clear saved credentials'
complete -c idenplane -f -n '__fish_use_subcommand' -a whoami      -d 'Show current authenticated user info'
complete -c idenplane -f -n '__fish_use_subcommand' -a init        -d 'Interactive setup wizard'
complete -c idenplane -f -n '__fish_use_subcommand' -a realm       -d 'Manage realms'
complete -c idenplane -f -n '__fish_use_subcommand' -a user        -d 'Manage users'
complete -c idenplane -f -n '__fish_use_subcommand' -a client      -d 'Manage clients'
complete -c idenplane -f -n '__fish_use_subcommand' -a role        -d 'Manage roles'
complete -c idenplane -f -n '__fish_use_subcommand' -a group       -d 'Manage groups'
complete -c idenplane -f -n '__fish_use_subcommand' -a config      -d 'Manage CLI configuration'
complete -c idenplane -f -n '__fish_use_subcommand' -a completion  -d 'Output shell completion script'
complete -c idenplane -f -n '__fish_use_subcommand' -a upgrade     -d 'Upgrade the Idenplane server to a new version'
complete -c idenplane -f -n '__fish_use_subcommand' -a migrate     -d 'Migrate users and configuration from another IdP'
complete -c idenplane -f -n '__fish_use_subcommand' -a plugins     -d 'Work with server plugins on this machine'

# realm subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from realm' -a 'list create get update delete export import'
# user subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from user'  -a 'list create get update delete set-password bulk-import'
# client subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from client' -a 'list create get update delete rotate-secret'
# role subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from role'  -a 'list create get update delete assign unassign'
# group subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from group' -a 'list create get update delete add-member remove-member members'
# config subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from config' -a 'show validate'
# completion subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from completion' -a 'bash zsh fish'
# plugins subcommands
complete -c idenplane -f -n '__fish_seen_subcommand_from plugins' -a 'hash'
`;

const SCRIPTS: Record<string, string> = {
  bash: BASH_COMPLETION,
  zsh: ZSH_COMPLETION,
  fish: FISH_COMPLETION,
};

const INSTALL_HINTS: Record<string, string> = {
  bash: `# Add to ~/.bashrc:\n# eval "$(idenplane completion bash)"`,
  zsh: `# Add to ~/.zshrc:\n# eval "$(idenplane completion zsh)"`,
  fish: `# Save to your fish completions directory:\n# idenplane completion fish > ~/.config/fish/completions/idenplane.fish`,
};

/**
 * Registers `idenplane completion <shell>`, which prints a shell completion
 * script for `bash`, `zsh`, or `fish` to stdout (plus an install hint when
 * run in a TTY).
 */
export function registerCompletionCommand(program: Command): void {
  program
    .command('completion <shell>')
    .description('Output shell completion script (bash, zsh, fish)')
    .action((shell: string) => {
      const script = SCRIPTS[shell];
      if (!script) {
        console.error(chalk.red(`Unknown shell "${shell}". Supported: bash, zsh, fish`));
        process.exitCode = 1;
        return;
      }
      process.stdout.write(script.trimStart());
      if (process.stdout.isTTY) {
        console.log(chalk.dim(`\n# --- Install hint ---`));
        console.log(chalk.dim(INSTALL_HINTS[shell]));
      }
    });
}
