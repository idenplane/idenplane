import { readFile } from 'fs/promises';
import type { VaultTransitConfig } from './kms-config.js';
import {
  checkDataKey,
  type GeneratedDataKey,
  type KmsProvider,
} from './kms-provider.js';

/** Each call to Vault gives up after this long. */
const VAULT_TIMEOUT_MS = 10_000;

/** The parts of fetch this provider uses (tests pass a fake). */
export type VaultFetch = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * Data keys from HashiCorp Vault's transit secrets engine, over its HTTP API
 * (no client library): `datakey/plaintext/<key>` makes one, `decrypt/<key>`
 * unwraps it. The token needs `update` on both paths.
 */
export class VaultTransitProvider implements KmsProvider {
  readonly name = 'vault-transit' as const;
  readonly keyRef: string;

  constructor(
    private readonly config: VaultTransitConfig,
    private readonly fetchFn: VaultFetch = (url, init) => fetch(url, init),
  ) {
    this.keyRef = config.keyId;
  }

  async generateDataKey(): Promise<GeneratedDataKey> {
    const data = await this.call(`datakey/plaintext/${this.config.keyId}`, {
      bits: 256,
    });
    const wrapped = data['ciphertext'];
    if (typeof wrapped !== 'string' || !wrapped.startsWith('vault:')) {
      throw new Error('vault-transit returned no wrapped data key');
    }
    return { plaintext: this.key(data), wrapped };
  }

  async unwrap(wrapped: string, keyRef: string): Promise<Buffer> {
    return this.key(
      await this.call(`decrypt/${keyRef}`, { ciphertext: wrapped }),
    );
  }

  private key(data: Record<string, unknown>): Buffer {
    const plaintext = data['plaintext'];
    return checkDataKey(
      this.name,
      typeof plaintext === 'string'
        ? Buffer.from(plaintext, 'base64')
        : undefined,
    );
  }

  /** The token: the configured one, or the file's (re-read every call). */
  private async token(): Promise<string> {
    if (this.config.token) return this.config.token;
    const token = (await readFile(this.config.tokenFile!, 'utf8')).trim();
    if (!token) {
      throw new Error(
        `vault-transit: the token file ${this.config.tokenFile} is empty`,
      );
    }
    return token;
  }

  private async call(
    path: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const url = `${this.config.address}/v1/${this.config.mount}/${path}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Vault-Token': await this.token(),
      'X-Vault-Request': 'true',
    };
    if (this.config.namespace) {
      headers['X-Vault-Namespace'] = this.config.namespace;
    }
    let res: Awaited<ReturnType<VaultFetch>>;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(VAULT_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(
        `vault-transit: ${this.config.mount}/${path} at ${this.config.address} failed: ${(err as Error).message}`,
        { cause: err },
      );
    }
    const text = await res.text();
    let json: { data?: Record<string, unknown>; errors?: unknown } = {};
    try {
      json = text ? (JSON.parse(text) as typeof json) : {};
    } catch {
      // not JSON: reported below by status
    }
    if (!res.ok) {
      const errors = Array.isArray(json.errors)
        ? json.errors.map(String).join('; ')
        : '';
      throw new Error(
        `vault-transit: ${this.config.mount}/${path} answered HTTP ${res.status}${errors ? `: ${errors}` : ''}`,
      );
    }
    if (!json.data || typeof json.data !== 'object') {
      throw new Error(
        `vault-transit: ${this.config.mount}/${path} returned no data`,
      );
    }
    return json.data;
  }
}
