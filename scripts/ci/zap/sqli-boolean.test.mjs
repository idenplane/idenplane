import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  isFalseConditionWithoutEffect,
  isRaisedOnThrottledResponse,
} from './sqli-boolean.mjs';

const BOOLEAN_INFO = (t, f) =>
  `The page results were successfully manipulated using the boolean conditions [${t}] and [${f}]\nThe parameter value being modified was stripped from the HTML output for the purposes of the comparison.\nData was returned for the original parameter.\nThe vulnerability was detected by successfully restricting the data originally returned, by manipulating the parameter.`;

// The false positive of the v0.26.0 release scan (run 47309830124): the
// realm export's own throttle answered 429.
const exportInstance = {
  uri: 'http://zap-app:3000/admin/realms/zapapi/export',
  method: 'POST',
  param: 'passphrase',
  attack: 'John Doe AND 1=1 -- ',
  evidence: '',
  otherinfo: BOOLEAN_INFO('John Doe AND 1=1 -- ', 'John Doe AND 1=2 -- '),
};
// The false positive of #2094 (run 47327562717): the realm import's
// credentials.version, whose responses differ only in their timestamp.
const importInstance = {
  uri: 'http://zap-app:3000/admin/realms/import?overwrite=true',
  method: 'POST',
  param: 'version',
  attack: "1' AND '1'='1' -- ",
  evidence: '',
  otherinfo: BOOLEAN_INFO("1' AND '1'='1' -- ", "1' AND '1'='2' -- "),
};
const response = (instance, status, extra = {}) => ({
  pluginId: '40018',
  method: instance.method,
  uri: instance.uri,
  param: instance.param,
  attack: instance.attack,
  status,
  ...extra,
});
const replay = (same, statuses = [400, 400, 400, 400]) => ({
  replay: { same, statuses },
});

// ---- 429 ------------------------------------------------------------------

test('raised on a 429: not evaluated', () => {
  assert.equal(
    isRaisedOnThrottledResponse(exportInstance, [
      response(exportInstance, 429),
    ]),
    true,
  );
});

test('raised on a normal response: open', () => {
  assert.equal(
    isRaisedOnThrottledResponse(exportInstance, [
      response(exportInstance, 200),
    ]),
    false,
  );
});

test('one of two matching responses is not a 429: open', () => {
  assert.equal(
    isRaisedOnThrottledResponse(exportInstance, [
      response(exportInstance, 429),
      response(exportInstance, 200),
    ]),
    false,
  );
});

test('no recorded response or unknown status: open', () => {
  assert.equal(isRaisedOnThrottledResponse(exportInstance, []), false);
  assert.equal(isRaisedOnThrottledResponse(exportInstance, undefined), false);
  assert.equal(
    isRaisedOnThrottledResponse(exportInstance, [
      response(exportInstance, null),
    ]),
    false,
  );
});

test('a 429 of another parameter, attack, URL, method or rule: open', () => {
  for (const other of [
    { param: 'includeUsers' },
    { attack: 'John Doe OR 1=1 -- ' },
    { uri: 'http://zap-app:3000/admin/realms/zapapi/users' },
    { method: 'GET' },
    { pluginId: '40019' },
  ])
    assert.equal(
      isRaisedOnThrottledResponse(exportInstance, [
        response(exportInstance, 429, other),
      ]),
      false,
      JSON.stringify(other),
    );
});

test('error-based or other detections (evidence or other text): open', () => {
  for (const check of [
    isRaisedOnThrottledResponse,
    isFalseConditionWithoutEffect,
  ]) {
    assert.equal(
      check({ ...importInstance, evidence: 'syntax error' }, [
        response(importInstance, 429, replay(true)),
      ]),
      false,
    );
    assert.equal(
      check(
        {
          ...importInstance,
          otherinfo:
            'The original page results were successfully replicated using the expression [5-2] as the parameter value',
        },
        [response(importInstance, 429, replay(true))],
      ),
      false,
    );
  }
});

// ---- Replay: the false condition changes nothing --------------------------

test('replay identical, same status as the alert: not evaluated', () => {
  assert.equal(
    isFalseConditionWithoutEffect(importInstance, [
      response(importInstance, 400, replay(true)),
    ]),
    true,
  );
});

test('replay differs (a real injection): open', () => {
  assert.equal(
    isFalseConditionWithoutEffect(importInstance, [
      response(importInstance, 200, replay(false, [200, 200, 200, 200])),
    ]),
    false,
  );
});

test('replay with another status than the alert, or throttled: open', () => {
  for (const [status, statuses] of [
    [200, [400, 400, 400, 400]],
    [400, [400, 200, 400, 400]],
    [429, [429, 429, 429, 429]],
    [null, [400, 400, 400, 400]],
  ])
    assert.equal(
      isFalseConditionWithoutEffect(importInstance, [
        response(importInstance, status, replay(true, statuses)),
      ]),
      false,
      JSON.stringify({ status, statuses }),
    );
});

test('no replay, incomplete replay, or one record without: open', () => {
  assert.equal(
    isFalseConditionWithoutEffect(importInstance, [
      response(importInstance, 400),
    ]),
    false,
  );
  assert.equal(
    isFalseConditionWithoutEffect(importInstance, [
      response(importInstance, 400, replay(true, [400, 400])),
    ]),
    false,
  );
  assert.equal(
    isFalseConditionWithoutEffect(importInstance, [
      response(importInstance, 400, replay(true)),
      response(importInstance, 400),
    ]),
    false,
  );
});

test('a replay of another parameter or attack: open', () => {
  for (const other of [{ param: 'name' }, { attack: '1 AND 1=1 -- ' }])
    assert.equal(
      isFalseConditionWithoutEffect(importInstance, [
        response(importInstance, 400, { ...replay(true), ...other }),
      ]),
      false,
    );
});

// ---- The gate end to end ----------------------------------------------------
const gate = fileURLToPath(new URL('./gate.mjs', import.meta.url));
const rules = fileURLToPath(
  new URL('../../../.zap/rules.tsv', import.meta.url),
);
for (const [name, instance, responses, expected, listed] of [
  [
    'gate: export 429',
    exportInstance,
    [response(exportInstance, 429)],
    0,
    /throttled \(429\)/,
  ],
  ['gate: export 200', exportInstance, [response(exportInstance, 200)], 1],
  ['gate: nothing recorded', exportInstance, undefined, 1],
  ['gate: unreadable record', exportInstance, 'not json', 1],
  [
    'gate: import replay identical',
    importInstance,
    [response(importInstance, 400, replay(true))],
    0,
    /false condition changed nothing/,
  ],
  [
    'gate: import replay differs',
    importInstance,
    [response(importInstance, 400, replay(false))],
    1,
  ],
  [
    'gate: import without replay',
    importInstance,
    [response(importInstance, 400)],
    1,
  ],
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
      if (listed) assert.match(result.stdout, listed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
