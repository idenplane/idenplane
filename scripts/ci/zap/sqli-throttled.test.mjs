import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isRaisedOnThrottledResponse } from './sqli-throttled.mjs';

// The false positive of the v0.26.0 release scan (run 47309830124): the
// realm export's own throttle answered 429.
const instance = {
  uri: 'http://zap-app:3000/admin/realms/zapapi/export',
  method: 'POST',
  param: 'passphrase',
  attack: 'John Doe AND 1=1 -- ',
  evidence: '',
  otherinfo:
    'The page results were successfully manipulated using the boolean conditions [John Doe AND 1=1 -- ] and [John Doe AND 1=2 -- ]\nThe parameter value being modified was stripped from the HTML output for the purposes of the comparison.\nData was returned for the original parameter.\nThe vulnerability was detected by successfully restricting the data originally returned, by manipulating the parameter.',
};
const response = (status, extra = {}) => ({
  pluginId: '40018',
  method: instance.method,
  uri: instance.uri,
  param: instance.param,
  attack: instance.attack,
  status,
  ...extra,
});

test('raised on a 429: not evaluated', () => {
  assert.equal(isRaisedOnThrottledResponse(instance, [response(429)]), true);
});

test('raised on a normal response: open', () => {
  assert.equal(isRaisedOnThrottledResponse(instance, [response(200)]), false);
});

test('one of two matching responses is not a 429: open', () => {
  assert.equal(
    isRaisedOnThrottledResponse(instance, [response(429), response(200)]),
    false,
  );
});

test('no recorded response: open', () => {
  assert.equal(isRaisedOnThrottledResponse(instance, []), false);
  assert.equal(isRaisedOnThrottledResponse(instance, undefined), false);
});

test('unknown status: open', () => {
  assert.equal(isRaisedOnThrottledResponse(instance, [response(null)]), false);
});

test('a 429 of another parameter, attack, URL or rule: open', () => {
  for (const other of [
    { param: 'includeUsers' },
    { attack: 'John Doe OR 1=1 -- ' },
    { uri: 'http://zap-app:3000/admin/realms/zapapi/users' },
    { method: 'GET' },
    { pluginId: '40019' },
  ])
    assert.equal(
      isRaisedOnThrottledResponse(instance, [response(429, other)]),
      false,
      JSON.stringify(other),
    );
});

test('error-based or other detections (evidence or other text): open', () => {
  assert.equal(
    isRaisedOnThrottledResponse({ ...instance, evidence: 'syntax error' }, [
      response(429),
    ]),
    false,
  );
  assert.equal(
    isRaisedOnThrottledResponse(
      {
        ...instance,
        otherinfo:
          'The original page results were successfully replicated using the expression [5-2] as the parameter value',
      },
      [response(429)],
    ),
    false,
  );
});

// The gate end to end: the same alert fails without the recorded responses
// and with a non-429 one, and passes, listed as not evaluated, with a 429.
const gate = fileURLToPath(new URL('./gate.mjs', import.meta.url));
const rules = fileURLToPath(
  new URL('../../../.zap/rules.tsv', import.meta.url),
);
for (const [name, responses, expected] of [
  ['gate: 429 recorded', [response(429)], 0],
  ['gate: 200 recorded', [response(200)], 1],
  ['gate: nothing recorded', undefined, 1],
  ['gate: unreadable record', 'not json', 1],
]) {
  test(name, () => {
    const dir = mkdtempSync(join(tmpdir(), 'zap-sqli-'));
    try {
      writeFileSync(
        join(dir, 'api.json'),
        JSON.stringify({
          site: [
            {
              alerts: [
                {
                  pluginid: '40018',
                  alertRef: '40018',
                  alert: 'SQL Injection',
                  riskcode: '3',
                  instances: [instance],
                },
              ],
            },
          ],
        }),
      );
      if (responses !== undefined)
        writeFileSync(
          join(dir, 'api-alert-responses.json'),
          typeof responses === 'string' ? responses : JSON.stringify(responses),
        );
      const result = spawnSync(process.execPath, [gate, dir, rules, 'api'], {
        encoding: 'utf8',
      });
      assert.equal(result.status, expected, result.stdout + result.stderr);
      if (expected === 0)
        assert.match(result.stdout, /Not evaluated: SQL Injection \(40018\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
