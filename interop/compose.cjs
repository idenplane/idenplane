const { spawnSync } = require('node:child_process');
const { resolve, sep } = require('node:path');
const { setTimeout } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

const root = pathToFileURL(resolve(__dirname, '..') + sep);

function composeFor(target, env = process.env) {
  function run(args, { capture = false, input, quiet = false } = {}) {
    const result = spawnSync('docker', [
      'compose', '--env-file', '.env.example', '--env-file', '.env',
      '-f', 'docker-compose.yml', '-f', 'walkthrough/compose.mail.yml',
      '-f', 'interop/compose.yml', '-f', `interop/${target}/compose.yml`,
      ...args,
    ], {
      cwd: root,
      env: { ...env, COMPOSE_PROJECT_NAME: env.COMPOSE_PROJECT_NAME ?? 'idenplane-interop' },
      encoding: 'utf8',
      stdio: [input === undefined ? 'inherit' : 'pipe', capture ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'],
      input,
      timeout: 150_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`Compose ${args[0]} failed for ${target} (${result.signal ?? result.status})${quiet ? `: ${result.stderr.trim()}` : ''}`);
    }
    return result.stdout;
  }

  return {
    run,
    exec: (args, options) => run(['exec', '-T', target, ...args], options),
    up: () => run(['up', '-d', '--no-deps', target]),
  };
}

async function waitForCommand(description, command) {
  const deadline = Date.now() + 120_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return command();
    } catch (error) {
      lastError = error;
    }
    await setTimeout(1_000);
  }
  throw new Error(`Timed out waiting for ${description}: ${lastError.message}`);
}

exports.root = root;
exports.composeFor = composeFor;
exports.waitForCommand = waitForCommand;
