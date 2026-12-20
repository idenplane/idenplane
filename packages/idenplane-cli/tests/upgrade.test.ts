import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, execSync } from 'node:child_process';
import { Console } from 'node:console';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import { deployThenVerify, getUpgradeHealth, registerUpgradeCommand } from '../src/commands/upgrade.js';
import { registerUpgradeStatusCommand } from '../src/commands/upgrade-status.js';
import { HttpClient } from '../src/http.js';

const version = { version: '1.3.0', schemaVersion: 'init', pendingMigrations: ['next'], databaseUpToDate: false };
const preValidation = { canProceed: true, checks: [], summary: { passed: 0, warnings: 0, failures: 0 } };
const configCompatibility = { compatible: true, version: version.version, issues: [], summary: { errors: 0, warnings: 0 } };
const preflight = {
  '/admin/system/version': version,
  '/admin/upgrade/pre-validation': preValidation,
  '/admin/upgrade/config-compatibility': configCompatibility,
};

async function runJson(t: TestContext, args: string[], responses: Record<string, unknown>) {
  for (const [key, value] of Object.entries({ IDENPLANE_SERVER_URL: 'http://idenplane.test', ADMIN_API_KEY: 'test' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    const path = url.pathname + url.search;
    requests.push(path);
    if (!(path in responses)) return new Response(null, { status: 503 });
    return Response.json(responses[path]);
  });

  // Intercept both Prisma entry points, including the named imports used by the CLI.
  const shell = t.mock.method(childProcess, 'execSync', (command: string) =>
    command.includes('migrate status') ? '✓ init\n✓ last' : '');
  const file = t.mock.method(childProcess, 'execFileSync', () => 'Prisma output');
  syncBuiltinESMExports();
  t.after(() => {
    shell.mock.restore();
    file.mock.restore();
    syncBuiltinESMExports();
  });
  assert.equal(execSync, shell);
  assert.equal(execFileSync, file);

  const program = new Command().exitOverride();
  registerUpgradeCommand(program);
  registerUpgradeStatusCommand(program);
  // node:test sends binary events through the original stdout while a prompt
  // awaits input. Give the CLI its own streams, including the console's cached ones.
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out = t.mock.getter(process, 'stdout', () => stdout);
  const err = t.mock.getter(process, 'stderr', () => stderr);
  const originalConsole = globalThis.console;
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    globalThis.console = new Console({ stdout, stderr });
    await program.parseAsync(['node', 'idenplane', ...args, '--json']);
    return {
      result: JSON.parse(stdout.read()?.toString() ?? ''),
      stderr: stderr.read()?.toString() ?? '',
      requests, shell, file, exitCode: process.exitCode,
    };
  } finally {
    globalThis.console = originalConsole;
    process.exitCode = previousExitCode;
    out.mock.restore();
    err.mock.restore();
  }
}

for (const pendingMigrations of [[], ['a', 'b']]) {
  test(`upgrade --dry-run --json prints a single preview with ${pendingMigrations.length} pending`, async (t) => {
    const { result, requests, shell, exitCode } = await runJson(t, ['upgrade', '--dry-run'], {
      '/admin/system/version': { ...version, pendingMigrations, databaseUpToDate: !pendingMigrations.length },
    });
    assert.deepEqual(result, { dryRun: true, pendingMigrations });
    assert.deepEqual(requests, ['/admin/system/version']);
    assert.equal(shell.mock.callCount(), 0);
    assert.equal(exitCode, undefined);
  });
}

for (const page of [{ entries: [], total: 0 }, { entries: [{ id: 'one', status: 'COMPLETED' }], total: 3 }]) {
  test(`upgrade:status --json prints just the requested page of ${page.total} entries`, async (t) => {
    const { result, requests, exitCode } = await runJson(t, ['upgrade:status', '--limit', '1'], {
      '/admin/system/version': version, '/admin/upgrade/audit?max=1': page,
    });
    assert.deepEqual(requests, ['/admin/system/version', '/admin/upgrade/audit?max=1']);
    assert.deepEqual(result, page);
    assert.equal(exitCode, undefined);
  });
}

test('upgrade:status --json returns an error object if history cannot be fetched', async (t) => {
  const { result, exitCode } = await runJson(t, ['upgrade:status'], { '/admin/system/version': version });
  assert.match(result.error, /Failed to retrieve upgrade audit history/);
  assert.equal(exitCode, 1);
});

test('upgrade --json combines preflight, deployment and health results in one document', async (t) => {
  const health = { healthy: true, checks: [], version: version.version, summary: preValidation.summary };
  const { result, shell, exitCode } = await runJson(t, ['upgrade', '--yes'], {
    ...preflight, '/admin/upgrade/health': health,
  });
  assert.equal(shell.mock.calls[0].arguments[0], 'npx prisma migrate deploy');
  assert.deepEqual(result, {
    preValidation, configCompatibility, migrationSuccess: true, applied: ['next'], healthOk: true, health,
  });
  assert.equal(exitCode, undefined);
});

test('upgrade --json preserves failed preflight results and skips deployment', async (t) => {
  const failed = { ...preValidation, canProceed: false };
  const { result, shell, exitCode } = await runJson(t, ['upgrade', '--yes'], {
    ...preflight, '/admin/upgrade/pre-validation': failed,
  });
  assert.deepEqual(result, { preValidation: failed });
  assert.equal(shell.mock.callCount(), 0);
  assert.equal(exitCode, 1);
});

test('upgrade --json prompts on stderr and reports a declined confirmation', async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  const input = new PassThrough();
  Object.defineProperty(process, 'stdin', { configurable: true, value: input });
  t.after(() => {
    input.destroy();
    Object.defineProperty(process, 'stdin', descriptor);
  });
  setImmediate(() => input.end('no\n'));
  const { result, stderr, shell } = await runJson(t, ['upgrade'], preflight);
  assert.match(stderr, /Apply 1 migration/);
  assert.deepEqual(result, { preValidation, configCompatibility, aborted: true });
  assert.equal(shell.mock.callCount(), 0);
});

test('upgrade --rollback --json keeps Prisma output out of the rollback result', async (t) => {
  const { result, file, exitCode } = await runJson(t, ['upgrade', '--rollback', '--yes'], preflight);
  assert.deepEqual(file.mock.calls[0].arguments[1], ['prisma', 'migrate', 'resolve', '--rolled-back', 'last']);
  assert.deepEqual(result, { rolledBack: 'last' });
  assert.equal(exitCode, undefined);
});

test('upgrade reads the post-upgrade health check and its check array', async (t) => {
  const health = {
    healthy: true,
    version: null,
    checks: [{ name: 'database', status: 'pass', message: 'Database reachable' }],
    summary: { passed: 1, warnings: 0, failures: 0 },
  };
  const fetch = t.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, _init?: RequestInit) => Response.json(health));
  assert.deepEqual(await getUpgradeHealth(new HttpClient({ serverUrl: 'https://idenplane.test' })), health);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(new URL(url as string).pathname, '/admin/upgrade/health');
  assert.equal((init as RequestInit).method, 'GET');
});

function recordingSteps(overrides: {
  deploy?: () => void;
  verify?: () => Promise<void>;
}) {
  const calls: string[] = [];
  const errors: { recovered?: unknown; verifyFailed?: unknown } = {};
  return {
    calls,
    errors,
    steps: {
      deploy: () => {
        calls.push('deploy');
        overrides.deploy?.();
      },
      verify: async () => {
        calls.push('verify');
        await overrides.verify?.();
      },
      recover: async (error: unknown) => {
        calls.push('recover');
        errors.recovered = error;
      },
      verifyFailed: (error: unknown) => {
        calls.push('verifyFailed');
        errors.verifyFailed = error;
      },
    },
  };
}

test('deployThenVerify: a successful deploy runs the post-upgrade checks and never recovers', async () => {
  const { calls, steps } = recordingSteps({});
  assert.equal(await deployThenVerify(steps), 'applied');
  assert.deepEqual(calls, ['deploy', 'verify']);
});

test('deployThenVerify: a failed deploy restores the backup and skips the post-upgrade checks', async () => {
  const deployError = new Error('sample migrate deploy failure');
  const { calls, errors, steps } = recordingSteps({
    deploy: () => {
      throw deployError;
    },
  });
  assert.equal(await deployThenVerify(steps), 'deploy-failed');
  assert.deepEqual(calls, ['deploy', 'recover']);
  assert.equal(errors.recovered, deployError);
});

test('deployThenVerify: a failure after the migrations are applied never restores the backup', async () => {
  // e.g. a health response of an unexpected shape making the report throw
  const verifyError = new TypeError('sample health report failure');
  const { calls, errors, steps } = recordingSteps({
    verify: async () => {
      throw verifyError;
    },
  });
  assert.equal(await deployThenVerify(steps), 'applied');
  assert.deepEqual(calls, ['deploy', 'verify', 'verifyFailed']);
  assert.equal(errors.verifyFailed, verifyError);
});
