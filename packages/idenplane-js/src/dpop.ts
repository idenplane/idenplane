/**
 * RFC 9449 DPoP for a browser (or any Web Crypto) client.
 *
 * The client holds an ECDSA P-256 key pair whose private key is created
 * non-extractable: script on the page can use it to sign, but can never read
 * it out, so a stolen access or refresh token is useless without the browser
 * that holds the key. Every request to the token and UserInfo endpoints then
 * carries a `DPoP` proof (§4), and the server binds the tokens it issues to
 * the key (`cnf.jkt`, §6).
 *
 * No Node-only APIs: Web Crypto, `btoa` and (optionally) IndexedDB.
 */

/** The DPoP request header (RFC 9449 §4.1). */
export const DPOP_HEADER = 'DPoP';
/** The response header carrying a server nonce (RFC 9449 §8). */
export const DPOP_NONCE_HEADER = 'DPoP-Nonce';

/** Where the key pair lives between page loads. */
export interface DpopKeyStore {
  /**
   * True when a saved key outlives the page (a login redirect comes back to
   * a new page that loads it). Only then is the authorization code bound to
   * the key (`dpop_jkt`).
   */
  readonly persistent?: boolean;
  load(): Promise<CryptoKeyPair | null>;
  save(keys: CryptoKeyPair): Promise<void>;
  clear(): Promise<void>;
}

/** Keeps the key for the life of the page only. */
export class MemoryDpopKeyStore implements DpopKeyStore {
  private keys: CryptoKeyPair | null = null;

  async load(): Promise<CryptoKeyPair | null> {
    return this.keys;
  }

  async save(keys: CryptoKeyPair): Promise<void> {
    this.keys = keys;
  }

  async clear(): Promise<void> {
    this.keys = null;
  }
}

/**
 * Keeps the key pair in IndexedDB. A `CryptoKey` is stored as itself
 * (structured clone), so the private key stays non-extractable: the database
 * holds a handle the browser can sign with, never the key's bytes.
 */
export class IndexedDbDpopKeyStore implements DpopKeyStore {
  readonly persistent = true;

  constructor(
    private readonly name: string,
    private readonly dbName = 'idenplane-dpop',
  ) {}

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('keys');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private async run<T>(
    mode: IDBTransactionMode,
    op: (store: IDBObjectStore) => IDBRequest,
  ): Promise<T> {
    const db = await this.open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const req = op(db.transaction('keys', mode).objectStore('keys'));
        req.onsuccess = () => resolve(req.result as T);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  async load(): Promise<CryptoKeyPair | null> {
    const keys = await this.run<CryptoKeyPair | undefined>('readonly', (s) => s.get(this.name));
    return keys ?? null;
  }

  async save(keys: CryptoKeyPair): Promise<void> {
    await this.run('readwrite', (s) => s.put(keys, this.name));
  }

  async clear(): Promise<void> {
    await this.run('readwrite', (s) => s.delete(this.name));
  }
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const encodeJson = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** The URI a proof is for (`htu`): no query, no fragment (RFC 9449 §4.2). */
export function dpopHtu(url: string): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}

/** The `ath` of an access token: base64url(SHA-256(token)) (RFC 9449 §4.2). */
export async function dpopAccessTokenHash(accessToken: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(accessToken));
  return base64url(new Uint8Array(digest));
}

/** Whether a response asks for a (new) server nonce (RFC 9449 §8, §9). */
async function asksForNonce(response: Response): Promise<boolean> {
  if (response.status === 401) {
    return /error="use_dpop_nonce"/.test(response.headers.get('WWW-Authenticate') ?? '');
  }
  if (response.status !== 400) return false;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: string } | null;
  return body?.error === 'use_dpop_nonce';
}

/**
 * Signs DPoP proofs with one non-extractable ES256 key, and remembers the
 * nonce each server last sent.
 */
export class DpopSigner {
  private keys: Promise<CryptoKeyPair> | null = null;
  private publicJwk: Promise<JsonWebKey> | null = null;
  /** Whether the current key is kept in a store that outlives the page. */
  private persisted = false;
  private readonly nonces = new Map<string, string>();

  constructor(private readonly store: DpopKeyStore = new MemoryDpopKeyStore()) {}

  private getKeys(): Promise<CryptoKeyPair> {
    this.keys ??= (async () => {
      const persistent = this.store.persistent === true;
      const stored = await this.store.load().catch(() => null);
      if (stored) {
        this.persisted = persistent;
        return stored;
      }
      const keys = await globalThis.crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        false, // the private key can sign, but is never exported
        ['sign', 'verify'],
      );
      const saved = await this.store.save(keys).then(
        () => true,
        () => false,
      );
      this.persisted = persistent && saved;
      return keys;
    })();
    return this.keys;
  }

  private getPublicJwk(): Promise<JsonWebKey> {
    this.publicJwk ??= this.getKeys().then(async ({ publicKey }) => {
      const { kty, crv, x, y } = await globalThis.crypto.subtle.exportKey('jwk', publicKey);
      return { kty, crv, x, y };
    });
    return this.publicJwk;
  }

  /** The RFC 7638 SHA-256 thumbprint of the key: what `cnf.jkt` and `dpop_jkt` carry. */
  async thumbprint(): Promise<string> {
    const { crv, kty, x, y } = await this.getPublicJwk();
    // Required members only, in lexicographic order (RFC 7638 §3.2).
    const canonical = JSON.stringify({ crv, kty, x, y });
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    return base64url(new Uint8Array(digest));
  }

  /**
   * The thumbprint to bind an authorization code to (`dpop_jkt`, RFC 9449
   * §10), or null when the key does not outlive the page: the login
   * redirect comes back to a new page, which must find the same key to
   * redeem a bound code.
   */
  async codeBindingThumbprint(): Promise<string | null> {
    await this.getKeys();
    return this.persisted ? this.thumbprint() : null;
  }

  /** A proof for one request. Pass the access token when calling a resource. */
  async proof(method: string, url: string, accessToken?: string): Promise<string> {
    const { privateKey } = await this.getKeys();
    const htu = dpopHtu(url);
    const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: await this.getPublicJwk() };
    const payload: Record<string, unknown> = {
      jti: globalThis.crypto.randomUUID(),
      htm: method.toUpperCase(),
      htu,
      iat: Math.floor(Date.now() / 1000),
    };
    if (accessToken) payload['ath'] = await dpopAccessTokenHash(accessToken);
    const nonce = this.nonces.get(new URL(url).origin);
    if (nonce) payload['nonce'] = nonce;
    const input = `${encodeJson(header)}.${encodeJson(payload)}`;
    // Web Crypto's ECDSA signature is r || s, the JWS (RFC 7518 §3.4) form.
    const signature = await globalThis.crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      new TextEncoder().encode(input),
    );
    return `${input}.${base64url(new Uint8Array(signature))}`;
  }

  /**
   * `fetch` with a proof. When the server asks for a nonce, the request is
   * sent once more with the nonce it gave (RFC 9449 §8.1, §9.1).
   */
  async fetch(url: string, init: RequestInit = {}, accessToken?: string): Promise<Response> {
    const send = async () => {
      const headers = new Headers(init.headers);
      headers.set(DPOP_HEADER, await this.proof(init.method ?? 'GET', url, accessToken));
      if (accessToken) headers.set('Authorization', `DPoP ${accessToken}`);
      const response = await fetch(url, { ...init, headers });
      const nonce = response.headers.get(DPOP_NONCE_HEADER);
      if (nonce) this.nonces.set(new URL(url).origin, nonce);
      return { response, nonce };
    };
    const first = await send();
    if (first.nonce && (await asksForNonce(first.response))) {
      return (await send()).response;
    }
    return first.response;
  }

  /** Forget the key (on logout): the next proof uses a new one. */
  async reset(): Promise<void> {
    this.keys = null;
    this.publicJwk = null;
    this.persisted = false;
    this.nonces.clear();
    await this.store.clear().catch(() => undefined);
  }
}

/** The key store for a client: IndexedDB when tokens outlive the page, else memory. */
export function defaultDpopKeyStore(storage: string, name: string): DpopKeyStore {
  if (storage !== 'memory' && typeof indexedDB !== 'undefined') {
    return new IndexedDbDpopKeyStore(name);
  }
  return new MemoryDpopKeyStore();
}
