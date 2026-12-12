import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isPiiOnlyInsideAuditHash } from './pii-audit-hash.mjs';

const gate = fileURLToPath(new URL('./gate.mjs', import.meta.url));
const rules = fileURLToPath(
  new URL('../../../.zap/rules.tsv', import.meta.url),
);

for (const [name, uri, evidence, expected] of [
  ['expected SMTP upstream failure', '/setup-wizard/smtp/test', '502', 0],
  ['SMTP internal error', '/setup-wizard/smtp/test', '500', 1],
  ['SMTP unavailable error', '/setup-wizard/smtp/test', '503', 1],
  ['missing status evidence', '/setup-wizard/smtp/test', undefined, 1],
  ['another endpoint', '/setup-wizard/smtp/test-other', '502', 1],
  ['trailing slash and query', '/setup-wizard/smtp/test/?x=1', '502', 0],
]) {
  test(name, () => {
    const dir = mkdtempSync(join(tmpdir(), 'zap-gate-'));
    try {
      writeFileSync(
        join(dir, 'api.json'),
        JSON.stringify({
          site: [
            {
              alerts: [
                {
                  pluginid: '100000',
                  alertRef: '100000-2',
                  alert: 'Server error',
                  riskcode: '1',
                  instances: [
                    {
                      uri: `http://zap-app:3000${uri}`,
                      method: 'POST',
                      evidence,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      );
      const result = spawnSync(process.execPath, [gate, dir, rules, 'api'], {
        encoding: 'utf8',
      });
      assert.equal(result.status, expected, result.stdout + result.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

const pii = {
  id: '123',
  method: 'GET',
  uri: 'http://zap-app:3000/admin/realms/zapapi/admin-events/verify',
  evidence: '4111111111111111',
};
const hashProof = { ...pii, pluginId: '10062', status: 200, hashOnly: true };

for (const [name, finding, responses] of [
  ['missing response proof', pii, []],
  ['unverified hash proof', pii, [{ ...hashProof, hashOnly: false }]],
  ['another alert ID', pii, [{ ...hashProof, id: '124' }]],
  ['different evidence', { ...pii, evidence: '4012888888881881' }, [hashProof]],
  [
    'another endpoint',
    { ...pii, uri: pii.uri + '/other' },
    [{ ...hashProof, uri: pii.uri + '/other' }],
  ],
  [
    'ambiguous response proof in a report without instance IDs',
    { ...pii, id: undefined },
    [hashProof, { ...hashProof, id: '124', hashOnly: false }],
  ],
]) {
  test(`keeps PII Disclosure open with ${name}`, () => {
    assert.equal(isPiiOnlyInsideAuditHash(finding, responses), false);
  });
}

for (const verified of [true, false]) {
  test(`the gate ${verified ? 'lists the audit hash collision' : 'fails unverified PII'}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'zap-gate-pii-'));
    try {
      writeFileSync(
        join(dir, 'api.json'),
        JSON.stringify({
          site: [
            {
              alerts: [
                {
                  pluginid: '10062',
                  alertRef: '10062',
                  alert: 'PII Disclosure',
                  riskcode: '3',
                  instances: [pii],
                },
              ],
            },
          ],
        }),
      );
      writeFileSync(
        join(dir, 'api-alert-responses.json'),
        JSON.stringify([{ ...hashProof, hashOnly: verified }]),
      );
      const result = spawnSync(process.execPath, [gate, dir, rules, 'api'], {
        encoding: 'utf8',
      });
      assert.equal(result.status, verified ? 0 : 1, result.stdout + result.stderr);
      if (verified) {
        assert.match(result.stdout, /matched only inside audit hashes/);
        assert.doesNotMatch(result.stdout, new RegExp(pii.evidence));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
