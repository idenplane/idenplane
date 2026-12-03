import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { VaultTransitConfig } from './kms-config.js';
import {
  VaultTransitProvider,
  type VaultFetch,
} from './vault-transit.provider.js';

const base: VaultTransitConfig = {
  provider: 'vault-transit',
  keyId: 'idenplane',
  address: 'https://vault.example.com:8200',
  mount: 'transit',
  token: 'tok',
  cacheTtlMs: 3_600_000,
  active: true,
};

const KEY = Buffer.alloc(32, 9).toString('base64');

/** A Vault that answers the transit endpoints; records every request. */
function fakeVault(
  answer?: (path: string) => { status: number; body: string },
) {
  const requests: Array<{
    url: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];
  const fetchFn: VaultFetch = jest.fn(async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const path = url.slice(url.indexOf('/v1/') + 4);
    const res = answer?.(path) ?? {
      status: 200,
      body: JSON.stringify({
        data: path.includes('/datakey/plaintext/')
          ? { plaintext: KEY, ciphertext: 'vault:v1:wrapped' }
          : { plaintext: KEY },
      }),
    };
    return {
      ok: res.status < 300,
      status: res.status,
      text: async () => res.body,
    };
  });
  return { fetchFn, requests };
}

describe('VaultTransitProvider', () => {
  it('creates a data key and unwraps it over the transit HTTP API', async () => {
    const vault = fakeVault();
    const provider = new VaultTransitProvider(
      { ...base, namespace: 'team' },
      vault.fetchFn,
    );
    const generated = await provider.generateDataKey();
    expect(generated).toEqual({
      plaintext: Buffer.alloc(32, 9),
      wrapped: 'vault:v1:wrapped',
    });
    await expect(
      provider.unwrap('vault:v1:wrapped', 'older-key'),
    ).resolves.toEqual(Buffer.alloc(32, 9));

    expect(vault.requests).toEqual([
      {
        url: 'https://vault.example.com:8200/v1/transit/datakey/plaintext/idenplane',
        headers: expect.objectContaining({
          'X-Vault-Token': 'tok',
          'X-Vault-Namespace': 'team',
        }),
        body: { bits: 256 },
      },
      {
        // The key the data key was wrapped with, as stored.
        url: 'https://vault.example.com:8200/v1/transit/decrypt/older-key',
        headers: expect.objectContaining({ 'X-Vault-Token': 'tok' }),
        body: { ciphertext: 'vault:v1:wrapped' },
      },
    ]);
  });

  it('reads the token from its file on every call', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vault-token-'));
    const file = join(dir, 'token');
    writeFileSync(file, 'first\n');
    const vault = fakeVault();
    const provider = new VaultTransitProvider(
      { ...base, token: undefined, tokenFile: file },
      vault.fetchFn,
    );
    await provider.unwrap('vault:v1:x', 'idenplane');
    writeFileSync(file, 'second');
    await provider.unwrap('vault:v1:x', 'idenplane');
    expect(vault.requests.map((r) => r.headers['X-Vault-Token'])).toEqual([
      'first',
      'second',
    ]);
  });

  it("reports Vault's errors with the status, never the token", async () => {
    const provider = new VaultTransitProvider(
      base,
      fakeVault(() => ({
        status: 403,
        body: JSON.stringify({ errors: ['permission denied'] }),
      })).fetchFn,
    );
    const err = await provider.generateDataKey().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('HTTP 403: permission denied');
    expect((err as Error).message).not.toContain('tok');
  });

  it('refuses an answer without a data key, or with one of the wrong size', async () => {
    const noKey = new VaultTransitProvider(
      base,
      fakeVault(() => ({ status: 200, body: '{"data":{}}' })).fetchFn,
    );
    await expect(noKey.generateDataKey()).rejects.toThrow(
      /no wrapped data key/,
    );
    const short = new VaultTransitProvider(
      base,
      fakeVault(() => ({
        status: 200,
        body: JSON.stringify({ data: { plaintext: 'AAAA' } }),
      })).fetchFn,
    );
    await expect(short.unwrap('vault:v1:x', 'idenplane')).rejects.toThrow(
      /3 bytes/,
    );
  });

  it('names the address when Vault cannot be reached', async () => {
    const provider = new VaultTransitProvider(base, async () => {
      throw new Error('connect ECONNREFUSED');
    });
    await expect(provider.unwrap('vault:v1:x', 'idenplane')).rejects.toThrow(
      'transit/decrypt/idenplane at https://vault.example.com:8200 failed: connect ECONNREFUSED',
    );
  });
});
