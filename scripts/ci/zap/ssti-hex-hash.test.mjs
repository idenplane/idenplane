import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expectedResult, isResultOnlyInsideHexHash } from './ssti-hex-hash.mjs';

// The false positive of #2080: the role name probe's sum, 39560, occurs only
// inside the admin-event chain hashes of the proof page.
const chained =
  'c8690840ea88627fac50395609db21adce478bd389a913a07af139074db7dde1';
const page = (extra = '') =>
  JSON.stringify([
    {
      action: 'CREATE',
      resourcePath: 'roles/zj{{21590|add:17970}}zj',
      seq: 2542,
      hash: chained,
    },
    {
      action: 'UPDATE',
      seq: 2543,
      prevHash: chained,
      hash: '37d70618f949d06a9b8ca1f0a44b4630e1980a7f282a6a0b1c2d3e4f5a6b7c8d',
    },
  ]) + extra;
const instance = {
  uri: 'http://zap-app:3000/admin/realms/zapapi/roles',
  method: 'POST',
  param: 'name',
  attack: 'zj{{21590|add:17970}}zj',
  evidence: '',
  otherinfo: `Proof found at [http://zap-app:3000/admin/realms/zapapi/admin-events]\ncontent:\n${page()}`,
};
const withPage = (extra) => ({
  ...instance,
  otherinfo: instance.otherinfo + extra,
});

test('computes the result each probe syntax would print', () => {
  assert.equal(expectedResult('zj{{21590|add:17970}}zj'), '39560');
  assert.equal(expectedResult('${7*7}'), '49');
  assert.equal(
    expectedResult('<%= 123456789*987654321 %>'),
    '121932631112635269',
  );
  assert.equal(expectedResult('{{config}}'), undefined);
});

test('a result found only inside hex hashes was not evaluated', () => {
  assert.equal(isResultOnlyInsideHexHash(instance), true);
});

for (const [name, changed] of [
  ['an evaluated result between the markers', withPage('zj39560zj')],
  ['a bare result outside the hashes', withPage(' 39560 ')],
  ['a result next to text that is not hex', withPage('x39560')],
  [
    'a result inside a hex run shorter than 32',
    {
      ...instance,
      otherinfo: instance.otherinfo.replaceAll(chained, chained.slice(0, 31)),
    },
  ],
  [
    'a result that is not on the page',
    { ...instance, attack: 'zj{{1|add:1}}zj' },
  ],
  ['evidence in the response itself', { ...instance, evidence: '39560' }],
  ['no proof page', { ...instance, otherinfo: '' }],
  ['an unknown probe', { ...instance, attack: '{{config}}' }],
]) {
  test(`keeps ${name} open`, () =>
    assert.equal(isResultOnlyInsideHexHash(changed), false));
}

const runGate = (inst) => {
  const dir = mkdtempSync(join(tmpdir(), 'zap-ssti-hex-'));
  try {
    writeFileSync(
      join(dir, 'api.json'),
      JSON.stringify({
        site: [
          {
            alerts: [
              {
                pluginid: '90035',
                alertRef: '90035',
                alert: 'Server Side Template Injection',
                riskcode: '3',
                instances: [inst],
              },
            ],
          },
        ],
      }),
    );
    return spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('./gate.mjs', import.meta.url)),
        dir,
        fileURLToPath(new URL('../../../.zap/rules.tsv', import.meta.url)),
        'api',
      ],
      { encoding: 'utf8' },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('the gate passes the hash-only match and lists it', () => {
  const result = runGate(instance);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Not evaluated: SSTI \(90035\)/);
  assert.match(
    result.stdout,
    /POST http:\/\/zap-app:3000\/admin\/realms\/zapapi\/roles/,
  );
});

test('the gate fails an evaluated result on the same page', () => {
  const result = runGate(withPage('zj39560zj'));
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Server Side Template Injection/);
  assert.doesNotMatch(result.stdout, /Not evaluated/);
});
