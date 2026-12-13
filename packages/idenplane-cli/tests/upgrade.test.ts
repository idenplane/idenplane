import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deployThenVerify, getUpgradeHealth } from '../src/commands/upgrade.js';
import { HttpClient } from '../src/http.js';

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
