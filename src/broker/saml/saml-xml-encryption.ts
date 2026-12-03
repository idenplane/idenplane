/**
 * Decryption of a SAML `EncryptedAssertion`, `EncryptedID` or
 * `EncryptedAttribute` (XML Encryption 1.1; all three are
 * `saml:EncryptedElementType`) for the broker, with Node's crypto only: no XML encryption library, so only what
 * is listed here is ever run.
 *
 * - Key transport: RSA-OAEP (`xmlenc#rsa-oaep-mgf1p`, and `xmlenc11#rsa-oaep`
 *   with its MGF), with SHA-1, SHA-256, SHA-384 or SHA-512 digests. RSA
 *   PKCS#1 v1.5 (`xmlenc#rsa-1_5`) only when the provider allows it
 *   (`allowRsa15KeyTransport`, off by default: it is the Bleichenbacher
 *   padding-oracle family).
 * - Content: AES-GCM (`xmlenc11#aes{128,192,256}-gcm`) and AES-CBC
 *   (`xmlenc#aes{128,192,256}-cbc`, ISO 10126 padding as XML Encryption
 *   specifies). Nothing else (no 3DES, no key wrap, no CipherReference).
 * - Shape: one EncryptedData of Type Element (or none named) with its
 *   EncryptionMethod and inline CipherValue; the EncryptedKey inside its
 *   KeyInfo or next to it in the encrypted element (at most
 *   {@link MAX_ENCRYPTED_KEYS}). Anything else is refused.
 *
 * Every failure is a {@link SamlDecryptionError}; the caller turns all of
 * them, and every check that follows until the plaintext is authenticated,
 * into one public message, so a sender learns nothing about why a
 * ciphertext was refused (no padding or parsing oracle).
 */
import {
  constants,
  createDecipheriv,
  createHash,
  createPrivateKey,
  privateDecrypt,
  randomBytes,
  timingSafeEqual,
  type KeyObject,
} from 'node:crypto';
import {
  SAML_ASSERTION_NS,
  XMLDSIG_NS,
  attr,
  childElements,
  is,
  q,
} from '../../saml/saml-request-verifier.js';

export const XMLENC_NS = 'http://www.w3.org/2001/04/xmlenc#';
export const XMLENC11_NS = 'http://www.w3.org/2009/xmlenc11#';

export const KEY_TRANSPORT = {
  rsaOaepMgf1p: 'http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p',
  rsaOaep: 'http://www.w3.org/2009/xmlenc11#rsa-oaep',
  rsa15: 'http://www.w3.org/2001/04/xmlenc#rsa-1_5',
} as const;

interface BlockCipher {
  cipher: string;
  keyLength: number;
  ivLength: number;
  gcm: boolean;
}

/** Content encryption algorithms, by URI. */
export const BLOCK_CIPHERS: Readonly<Record<string, BlockCipher>> = {
  'http://www.w3.org/2009/xmlenc11#aes128-gcm': {
    cipher: 'aes-128-gcm',
    keyLength: 16,
    ivLength: 12,
    gcm: true,
  },
  'http://www.w3.org/2009/xmlenc11#aes192-gcm': {
    cipher: 'aes-192-gcm',
    keyLength: 24,
    ivLength: 12,
    gcm: true,
  },
  'http://www.w3.org/2009/xmlenc11#aes256-gcm': {
    cipher: 'aes-256-gcm',
    keyLength: 32,
    ivLength: 12,
    gcm: true,
  },
  'http://www.w3.org/2001/04/xmlenc#aes128-cbc': {
    cipher: 'aes-128-cbc',
    keyLength: 16,
    ivLength: 16,
    gcm: false,
  },
  'http://www.w3.org/2001/04/xmlenc#aes192-cbc': {
    cipher: 'aes-192-cbc',
    keyLength: 24,
    ivLength: 16,
    gcm: false,
  },
  'http://www.w3.org/2001/04/xmlenc#aes256-cbc': {
    cipher: 'aes-256-cbc',
    keyLength: 32,
    ivLength: 16,
    gcm: false,
  },
};

/** The content encryption algorithms published in SP metadata, preferred first. */
export const PUBLISHED_DATA_ALGORITHMS = [
  'http://www.w3.org/2009/xmlenc11#aes256-gcm',
  'http://www.w3.org/2009/xmlenc11#aes128-gcm',
  'http://www.w3.org/2001/04/xmlenc#aes256-cbc',
  'http://www.w3.org/2001/04/xmlenc#aes128-cbc',
] as const;

/** OAEP digest algorithms (DigestMethod), by URI. */
const OAEP_DIGESTS: Readonly<Record<string, string>> = {
  'http://www.w3.org/2000/09/xmldsig#sha1': 'sha1',
  'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256',
  'http://www.w3.org/2001/04/xmldsig-more#sha384': 'sha384',
  'http://www.w3.org/2001/04/xmlenc#sha512': 'sha512',
};

/** MGF1 digests of `xmlenc11#rsa-oaep` (xenc11:MGF), by URI. */
const MGF1_DIGESTS: Readonly<Record<string, string>> = {
  'http://www.w3.org/2009/xmlenc11#mgf1sha1': 'sha1',
  'http://www.w3.org/2009/xmlenc11#mgf1sha224': 'sha224',
  'http://www.w3.org/2009/xmlenc11#mgf1sha256': 'sha256',
  'http://www.w3.org/2009/xmlenc11#mgf1sha384': 'sha384',
  'http://www.w3.org/2009/xmlenc11#mgf1sha512': 'sha512',
};

const TYPE_ELEMENT = 'http://www.w3.org/2001/04/xmlenc#Element';
const GCM_TAG_LENGTH = 16;
/** EncryptedKeys tried for one assertion (one per recipient key, at most). */
export const MAX_ENCRYPTED_KEYS = 4;

/** A ciphertext the broker refuses; `reason` is logged only. */
export class SamlDecryptionError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'SamlDecryptionError';
  }
}

/** What the broker decrypts with. */
export interface SamlDecryptionKey {
  /** The SP encryption private key (PEM). */
  privateKeyPem: string;
  /** Accept RSA PKCS#1 v1.5 key transport. */
  allowRsa15: boolean;
  /** Our entity ID: an EncryptedKey with another Recipient is skipped. */
  recipient?: string;
}

function algorithmOf(el: Element): string {
  return el.getAttribute('Algorithm') ?? '';
}

/** Strict base64 of a CipherValue (whitespace allowed between characters). */
function base64Of(el: Element, what: string): Buffer {
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType !== 3) {
      throw new SamlDecryptionError(`${what} must contain text only`);
    }
  }
  const compact = (el.textContent ?? '').replace(/[\r\n\t ]+/g, '');
  if (
    !compact ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) ||
    compact.length % 4 !== 0
  ) {
    throw new SamlDecryptionError(`${what} is not base64`);
  }
  return Buffer.from(compact, 'base64');
}

/** The single child named so, or an error. */
function single(parent: Element, ns: string, name: string): Element {
  const found = childElements(parent).filter((c) => is(c, ns, name));
  if (found.length !== 1) {
    throw new SamlDecryptionError(
      `expected exactly one ${name} in ${parent.localName}`,
    );
  }
  return found[0];
}

/** CipherData → its CipherValue bytes (CipherReference refused). */
function cipherValue(parent: Element, what: string): Buffer {
  const data = single(parent, XMLENC_NS, 'CipherData');
  const children = childElements(data);
  if (children.length !== 1 || !is(children[0], XMLENC_NS, 'CipherValue')) {
    throw new SamlDecryptionError(
      `${what} CipherData must hold one CipherValue (CipherReference is not supported)`,
    );
  }
  return base64Of(children[0], `${what} CipherValue`);
}

// ─── KEY TRANSPORT ──────────────────────────────────────

/** MGF1 (RFC 8017 §B.2.1). */
function mgf1(seed: Buffer, length: number, hash: string): Buffer {
  const out: Buffer[] = [];
  let total = 0;
  for (let counter = 0; total < length; counter++) {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter);
    const block = createHash(hash).update(seed).update(c).digest();
    out.push(block);
    total += block.length;
  }
  return Buffer.concat(out).subarray(0, length);
}

/**
 * EME-OAEP decoding (RFC 8017 §7.1.2 step 3) of a raw RSA result, for a
 * digest and MGF1 digest that differ (Node's OAEP uses one digest for
 * both). The checks are folded into one flag so the work done does not
 * depend on where the encoding is wrong.
 */
export function oaepDecode(
  em: Buffer,
  digest: string,
  mgfDigest: string,
  label: Buffer,
): Buffer {
  const hLen = createHash(digest).digest().length;
  const k = em.length;
  if (k < 2 * hLen + 2) throw new SamlDecryptionError('OAEP decoding failed');
  const lHash = createHash(digest).update(label).digest();
  const maskedSeed = em.subarray(1, 1 + hLen);
  const maskedDb = em.subarray(1 + hLen);
  const seedMask = mgf1(maskedDb, hLen, mgfDigest);
  const seed = Buffer.alloc(hLen);
  for (let i = 0; i < hLen; i++) seed[i] = maskedSeed[i] ^ seedMask[i];
  const dbMask = mgf1(seed, k - hLen - 1, mgfDigest);
  const db = Buffer.alloc(k - hLen - 1);
  for (let i = 0; i < db.length; i++) db[i] = maskedDb[i] ^ dbMask[i];
  let bad = em[0] !== 0 ? 1 : 0;
  bad |= timingSafeEqual(db.subarray(0, hLen), lHash) ? 0 : 1;
  // The first non-zero byte after lHash must be 0x01.
  let separator = -1;
  let lookingForSeparator = 1;
  for (let i = hLen; i < db.length; i++) {
    const isOne = db[i] === 1 ? 1 : 0;
    const isZero = db[i] === 0 ? 1 : 0;
    if (lookingForSeparator && isOne) separator = i;
    if (lookingForSeparator && !isOne && !isZero) bad |= 1;
    if (isOne) lookingForSeparator = 0;
  }
  if (separator < 0) bad |= 1;
  if (bad) throw new SamlDecryptionError('OAEP decoding failed');
  return db.subarray(separator + 1);
}

/** The content key carried by an EncryptedKey. */
function unwrapKey(
  encryptedKey: Element,
  key: KeyObject,
  allowRsa15: boolean,
  keyLength: number,
): Buffer {
  const method = single(encryptedKey, XMLENC_NS, 'EncryptionMethod');
  const algorithm = algorithmOf(method);
  const ciphertext = cipherValue(encryptedKey, 'EncryptedKey');
  const modulusBytes = Math.ceil(
    (key.asymmetricKeyDetails?.modulusLength ?? 0) / 8,
  );
  if (ciphertext.length !== modulusBytes) {
    throw new SamlDecryptionError(
      'the EncryptedKey is not the size of the key',
    );
  }

  if (algorithm === KEY_TRANSPORT.rsa15) {
    if (!allowRsa15) {
      throw new SamlDecryptionError(
        'RSA PKCS#1 v1.5 key transport (rsa-1_5) is not allowed for this provider',
      );
    }
    let cek: Buffer;
    try {
      // OpenSSL's implicit rejection returns a random value for a bad
      // padding instead of an error.
      cek = privateDecrypt(
        { key, padding: constants.RSA_PKCS1_PADDING },
        ciphertext,
      );
    } catch {
      cek = randomBytes(keyLength);
    }
    // A key of the wrong size is replaced, not reported: what happens next
    // must not depend on the padding (Bleichenbacher).
    return cek.length === keyLength ? cek : randomBytes(keyLength);
  }

  if (
    algorithm !== KEY_TRANSPORT.rsaOaepMgf1p &&
    algorithm !== KEY_TRANSPORT.rsaOaep
  ) {
    throw new SamlDecryptionError(
      `key transport algorithm ${q(algorithm)} is not supported`,
    );
  }
  let digest = 'sha1';
  let mgfDigest = 'sha1';
  let label: Buffer = Buffer.alloc(0);
  for (const child of childElements(method)) {
    if (is(child, XMLDSIG_NS, 'DigestMethod')) {
      const d = OAEP_DIGESTS[algorithmOf(child)];
      if (!d) {
        throw new SamlDecryptionError(
          `OAEP digest ${q(algorithmOf(child))} is not supported`,
        );
      }
      digest = d;
    } else if (
      is(child, XMLENC11_NS, 'MGF') &&
      algorithm === KEY_TRANSPORT.rsaOaep
    ) {
      const m = MGF1_DIGESTS[algorithmOf(child)];
      if (!m) {
        throw new SamlDecryptionError(
          `OAEP MGF ${q(algorithmOf(child))} is not supported`,
        );
      }
      mgfDigest = m;
    } else if (is(child, XMLENC_NS, 'OAEPparams')) {
      label = base64Of(child, 'OAEPparams');
    } else {
      throw new SamlDecryptionError(
        `unexpected element ${q(child.localName)} in the key EncryptionMethod`,
      );
    }
  }
  try {
    if (digest === mgfDigest) {
      return privateDecrypt(
        {
          key,
          padding: constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: digest,
          oaepLabel: label,
        },
        ciphertext,
      );
    }
    const em = privateDecrypt(
      { key, padding: constants.RSA_NO_PADDING },
      ciphertext,
    );
    return oaepDecode(em, digest, mgfDigest, label);
  } catch {
    throw new SamlDecryptionError('the EncryptedKey does not decrypt');
  }
}

// ─── CONTENT ────────────────────────────────────────────

/** Decrypts CipherValue bytes (IV, ciphertext and, for GCM, tag). */
function decryptContent(
  data: Buffer,
  cipher: BlockCipher,
  cek: Buffer,
): Buffer {
  if (cek.length !== cipher.keyLength) {
    throw new SamlDecryptionError('the content key has the wrong length');
  }
  if (cipher.gcm) {
    if (data.length < cipher.ivLength + GCM_TAG_LENGTH + 1) {
      throw new SamlDecryptionError('the ciphertext is too short');
    }
    const iv = data.subarray(0, cipher.ivLength);
    const tag = data.subarray(data.length - GCM_TAG_LENGTH);
    const body = data.subarray(cipher.ivLength, data.length - GCM_TAG_LENGTH);
    try {
      const decipher = createDecipheriv(
        cipher.cipher as 'aes-256-gcm',
        cek,
        iv,
        { authTagLength: GCM_TAG_LENGTH },
      );
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]);
    } catch {
      throw new SamlDecryptionError('the ciphertext does not decrypt');
    }
  }
  const body = data.subarray(cipher.ivLength);
  if (body.length === 0 || body.length % 16 !== 0) {
    throw new SamlDecryptionError('the ciphertext is not whole blocks');
  }
  let plain: Buffer;
  try {
    const decipher = createDecipheriv(
      cipher.cipher,
      cek,
      data.subarray(0, cipher.ivLength),
    );
    decipher.setAutoPadding(false);
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new SamlDecryptionError('the ciphertext does not decrypt');
  }
  // ISO 10126 (XML Encryption §5.2): the last byte is the padding length,
  // the other padding bytes are arbitrary.
  const pad = plain[plain.length - 1];
  if (pad < 1 || pad > 16) {
    throw new SamlDecryptionError('the ciphertext does not decrypt');
  }
  return plain.subarray(0, plain.length - pad);
}

// ─── ENTRY POINT ────────────────────────────────────────

/**
 * The EncryptedKeys of an encrypted element: in EncryptedData/KeyInfo (as
 * ADFS, Shibboleth and Keycloak place it) and next to EncryptedData (with
 * a RetrievalMethod or none).
 */
function encryptedKeysOf(
  encryptedAssertion: Element,
  encryptedData: Element,
): Element[] {
  const name = encryptedAssertion.localName;
  const keys: Element[] = [];
  const keyInfos = childElements(encryptedData).filter((c) =>
    is(c, XMLDSIG_NS, 'KeyInfo'),
  );
  if (keyInfos.length > 1) {
    throw new SamlDecryptionError('EncryptedData has more than one KeyInfo');
  }
  for (const child of keyInfos.length ? childElements(keyInfos[0]) : []) {
    if (is(child, XMLENC_NS, 'EncryptedKey')) keys.push(child);
    else if (
      !is(child, XMLDSIG_NS, 'RetrievalMethod') &&
      !is(child, XMLDSIG_NS, 'KeyName')
    ) {
      throw new SamlDecryptionError(
        `unexpected element ${q(child.localName)} in the EncryptedData KeyInfo`,
      );
    }
  }
  for (const child of childElements(encryptedAssertion)) {
    if (is(child, XMLENC_NS, 'EncryptedKey')) keys.push(child);
  }
  if (!keys.length) {
    throw new SamlDecryptionError(`the ${name} has no EncryptedKey`);
  }
  if (keys.length > MAX_ENCRYPTED_KEYS) {
    throw new SamlDecryptionError(`the ${name} has too many keys`);
  }
  return keys;
}

/** Checks the children of an encrypted element and returns EncryptedData. */
function encryptedDataOf(encryptedAssertion: Element): Element {
  const name = encryptedAssertion.localName;
  let data: Element | null = null;
  for (const child of childElements(encryptedAssertion)) {
    if (is(child, XMLENC_NS, 'EncryptedData')) {
      if (data) {
        throw new SamlDecryptionError(
          `the ${name} has more than one EncryptedData`,
        );
      }
      data = child;
    } else if (!is(child, XMLENC_NS, 'EncryptedKey') || !data) {
      // Schema: EncryptedData, then EncryptedKey*.
      throw new SamlDecryptionError(
        `unexpected element ${q(child.localName)} in ${name}`,
      );
    }
  }
  if (!data) {
    throw new SamlDecryptionError(`the ${name} has no EncryptedData`);
  }
  const type = attr(data, 'Type');
  if (type !== null && type !== TYPE_ELEMENT) {
    throw new SamlDecryptionError(
      `EncryptedData Type ${q(type)} is not Element`,
    );
  }
  for (const child of childElements(data)) {
    if (
      !is(child, XMLENC_NS, 'EncryptionMethod') &&
      !is(child, XMLDSIG_NS, 'KeyInfo') &&
      !is(child, XMLENC_NS, 'CipherData') &&
      !is(child, XMLENC_NS, 'EncryptionProperties')
    ) {
      throw new SamlDecryptionError(
        `unexpected element ${q(child.localName)} in EncryptedData`,
      );
    }
  }
  return data;
}

/**
 * The plaintext of an EncryptedAssertion (`saml:EncryptedAssertion`, as
 * found in the Response the caller trusts), as a UTF-8 string. Its
 * authenticity is the caller's business: a signature over the Response
 * (which covers the ciphertext) or over the decrypted Assertion.
 */
export function decryptEncryptedAssertion(
  encryptedAssertion: Element,
  key: SamlDecryptionKey,
): string {
  if (!is(encryptedAssertion, SAML_ASSERTION_NS, 'EncryptedAssertion')) {
    throw new SamlDecryptionError('not an EncryptedAssertion');
  }
  return decryptEncryptedElement(encryptedAssertion, key);
}

/** The SAML elements of type EncryptedElementType this module decrypts. */
export const ENCRYPTED_ELEMENTS = [
  'EncryptedAssertion',
  'EncryptedID',
  'EncryptedAttribute',
] as const;

/**
 * The plaintext of any of {@link ENCRYPTED_ELEMENTS}, as a UTF-8 string,
 * with the same rules as an EncryptedAssertion. Its authenticity is the
 * caller's business: an EncryptedID or EncryptedAttribute is decrypted
 * only from an assertion whose signature was already checked.
 */
export function decryptEncryptedElement(
  encryptedAssertion: Element,
  key: SamlDecryptionKey,
): string {
  if (
    !ENCRYPTED_ELEMENTS.some((name) =>
      is(encryptedAssertion, SAML_ASSERTION_NS, name),
    )
  ) {
    throw new SamlDecryptionError('not a SAML encrypted element');
  }
  const name = encryptedAssertion.localName;
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(key.privateKeyPem);
  } catch {
    throw new SamlDecryptionError('the SP encryption key cannot be read');
  }
  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new SamlDecryptionError('the SP encryption key is not RSA');
  }
  const data = encryptedDataOf(encryptedAssertion);
  const algorithm = algorithmOf(single(data, XMLENC_NS, 'EncryptionMethod'));
  const cipher = BLOCK_CIPHERS[algorithm];
  if (!cipher) {
    throw new SamlDecryptionError(
      `content encryption algorithm ${q(algorithm)} is not supported`,
    );
  }
  const content = cipherValue(data, 'EncryptedData');
  const reasons: string[] = [];
  for (const encryptedKey of encryptedKeysOf(encryptedAssertion, data)) {
    const recipient = attr(encryptedKey, 'Recipient');
    if (recipient !== null && key.recipient && recipient !== key.recipient) {
      reasons.push(`an EncryptedKey is for ${q(recipient)}`);
      continue;
    }
    try {
      const cek = unwrapKey(
        encryptedKey,
        privateKey,
        key.allowRsa15,
        cipher.keyLength,
      );
      const plain = decryptContent(content, cipher, cek);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(plain);
      return text;
    } catch (err) {
      if (err instanceof SamlDecryptionError) {
        reasons.push(err.reason);
        continue;
      }
      if (err instanceof TypeError) {
        reasons.push('the plaintext is not UTF-8');
        continue;
      }
      throw err;
    }
  }
  throw new SamlDecryptionError(
    `no EncryptedKey decrypts the ${name} (${reasons.join('; ')})`,
  );
}

/**
 * The namespace declarations in scope at `el` (its own and its ancestors',
 * nearest first), so a decrypted fragment that uses a prefix declared on
 * the Response still parses on its own.
 */
export function inScopeNamespaces(el: Element): Map<string, string> {
  const found = new Map<string, string>();
  for (
    let node: Node | null = el;
    node && node.nodeType === 1;
    node = node.parentNode
  ) {
    for (const a of Array.from((node as Element).attributes)) {
      const name = a.name;
      if (name !== 'xmlns' && !name.startsWith('xmlns:')) continue;
      if (!found.has(name)) found.set(name, a.value);
    }
  }
  return found;
}
