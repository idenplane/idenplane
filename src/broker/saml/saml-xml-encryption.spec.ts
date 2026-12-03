import { randomBytes } from 'node:crypto';
import { parseStrictXml } from '../../saml/saml-request-verifier.js';
import {
  SamlDecryptionError,
  decryptEncryptedAssertion,
  inScopeNamespaces,
  oaepDecode,
  type SamlDecryptionKey,
} from './saml-xml-encryption.js';
import {
  ENC,
  encryptAssertion,
  makeFakeIdp,
  type FakeEncryptOptions,
  type FakeIdp,
} from './__mocks__/fake-saml-idp.js';

/**
 * XML Encryption of assertions, with SP keys made here: every supported
 * key transport and content algorithm decrypts what an IdP encrypts, and
 * anything else is refused with a SamlDecryptionError.
 */

const SP_ENTITY = 'https://iam.example.com/realms/r/broker/okta/saml/metadata';
const PLAIN =
  '<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_a1" Version="2.0"/>';

let sp: FakeIdp;
let otherSp: FakeIdp;

beforeAll(async () => {
  sp = await makeFakeIdp('sp');
  otherSp = await makeFakeIdp('other-sp');
});

const key = (over: Partial<SamlDecryptionKey> = {}): SamlDecryptionKey => ({
  privateKeyPem: sp.privateKeyPem,
  allowRsa15: false,
  recipient: SP_ENTITY,
  ...over,
});

const element = (xml: string): Element => parseStrictXml(xml).documentElement;

const encrypted = (over: Partial<FakeEncryptOptions> = {}) =>
  element(
    encryptAssertion(PLAIN, { certificatePem: sp.certificatePem, ...over }),
  );

function reason(el: Element, k = key()): string {
  try {
    decryptEncryptedAssertion(el, k);
  } catch (err) {
    expect(err).toBeInstanceOf(SamlDecryptionError);
    return (err as SamlDecryptionError).reason;
  }
  throw new Error('decrypted');
}

describe('decryptEncryptedAssertion', () => {
  describe('decrypts what an IdP encrypts', () => {
    const cases: [string, Partial<FakeEncryptOptions>][] = [
      ['AES-256-GCM, OAEP (mgf1p, SHA-1)', {}],
      ['AES-128-GCM', { dataAlgorithm: ENC.aes128gcm }],
      ['AES-256-CBC', { dataAlgorithm: ENC.aes256cbc }],
      ['AES-128-CBC', { dataAlgorithm: ENC.aes128cbc }],
      ['OAEP mgf1p with a SHA-256 digest', { digest: 'sha256' }],
      [
        'xmlenc11 rsa-oaep, SHA-256 digest and MGF1-SHA-256',
        { keyAlgorithm: ENC.rsaOaep, digest: 'sha256', mgf: 'sha256' },
      ],
      [
        'xmlenc11 rsa-oaep, SHA-256 digest and MGF1-SHA-1 (they differ)',
        { keyAlgorithm: ENC.rsaOaep, digest: 'sha256' },
      ],
      [
        'xmlenc11 rsa-oaep, SHA-512 digest and MGF1-SHA-256',
        { keyAlgorithm: ENC.rsaOaep, digest: 'sha512', mgf: 'sha256' },
      ],
      ['the EncryptedKey next to EncryptedData', { keyPlacement: 'sibling' }],
      ['an EncryptedKey for our entity ID', { recipient: SP_ENTITY }],
    ];
    it.each(cases)('%s', (_name, over) => {
      expect(decryptEncryptedAssertion(encrypted(over), key())).toBe(PLAIN);
    });

    it('RSA 1.5 key transport, when the provider allows it', () => {
      expect(
        decryptEncryptedAssertion(
          encrypted({ keyAlgorithm: ENC.rsa15 }),
          key({ allowRsa15: true }),
        ),
      ).toBe(PLAIN);
    });
  });

  describe('refuses', () => {
    it('RSA 1.5 key transport by default', () => {
      expect(reason(encrypted({ keyAlgorithm: ENC.rsa15 }))).toMatch(
        /rsa-1_5\) is not allowed/,
      );
    });

    it('a ciphertext for another SP key', () => {
      expect(
        reason(encrypted({ certificatePem: otherSp.certificatePem })),
      ).toMatch(/does not decrypt/);
    });

    it('an EncryptedKey addressed to another recipient', () => {
      expect(reason(encrypted({ recipient: 'https://other.example' }))).toMatch(
        /an EncryptedKey is for/,
      );
    });

    it('an unsupported content algorithm (3DES)', () => {
      expect(reason(encrypted({ dataAlgorithm: ENC.tripleDes }))).toMatch(
        /content encryption algorithm .* is not supported/,
      );
    });

    it('a tampered GCM ciphertext', () => {
      const el = encrypted();
      const value = el.getElementsByTagNameNS(
        'http://www.w3.org/2001/04/xmlenc#',
        'CipherValue',
      );
      const content = value[value.length - 1];
      const bytes = Buffer.from(content.textContent!, 'base64');
      bytes[20] ^= 1;
      content.textContent = bytes.toString('base64');
      expect(reason(el)).toMatch(/the ciphertext does not decrypt/);
    });

    it('a CBC ciphertext that is not whole blocks', () => {
      const el = encrypted({ dataAlgorithm: ENC.aes128cbc });
      const values = el.getElementsByTagNameNS(
        'http://www.w3.org/2001/04/xmlenc#',
        'CipherValue',
      );
      const content = values[values.length - 1];
      const bytes = Buffer.from(content.textContent!, 'base64');
      content.textContent = bytes
        .subarray(0, bytes.length - 3)
        .toString('base64');
      expect(reason(el)).toMatch(/not whole blocks/);
    });

    it('a CipherReference instead of a CipherValue', () => {
      const xml = encryptAssertion(PLAIN, {
        certificatePem: sp.certificatePem,
        keyPlacement: 'sibling',
      }).replace(
        /<xenc:CipherData><xenc:CipherValue>[^<]*<\/xenc:CipherValue><\/xenc:CipherData><\/xenc:EncryptedData>/,
        '<xenc:CipherData><xenc:CipherReference URI="https://attacker.example/x"/></xenc:CipherData></xenc:EncryptedData>',
      );
      expect(reason(element(xml))).toMatch(/CipherReference is not supported/);
    });

    it('a second EncryptedData', () => {
      const xml = encryptAssertion(PLAIN, {
        certificatePem: sp.certificatePem,
      });
      const data = /<xenc:EncryptedData[\s\S]*<\/xenc:EncryptedData>/.exec(
        xml,
      )![0];
      expect(reason(element(xml.replace(data, data + data)))).toMatch(
        /more than one EncryptedData|unexpected element/,
      );
    });

    it('an EncryptedData Type other than Element', () => {
      const xml = encryptAssertion(PLAIN, {
        certificatePem: sp.certificatePem,
      }).replace(
        'Type="http://www.w3.org/2001/04/xmlenc#Element"',
        'Type="http://www.w3.org/2001/04/xmlenc#Content"',
      );
      expect(reason(element(xml))).toMatch(/is not Element/);
    });

    it('no EncryptedKey', () => {
      const xml = encryptAssertion(PLAIN, {
        certificatePem: sp.certificatePem,
        keyPlacement: 'sibling',
      }).replace(/<xenc:EncryptedKey[\s\S]*<\/xenc:EncryptedKey>/, '');
      expect(reason(element(xml))).toMatch(/has no EncryptedKey/);
    });

    it('more EncryptedKeys than it tries', () => {
      const xml = encryptAssertion(PLAIN, {
        certificatePem: sp.certificatePem,
        keyPlacement: 'sibling',
      });
      const k = /<xenc:EncryptedKey[\s\S]*<\/xenc:EncryptedKey>/.exec(xml)![0];
      expect(reason(element(xml.replace(k, k.repeat(5))))).toMatch(
        /too many keys/,
      );
    });

    it('an EncryptedKey of the wrong size', () => {
      const xml = encryptAssertion(PLAIN, {
        certificatePem: sp.certificatePem,
        keyPlacement: 'sibling',
      }).replace(
        /(<xenc:EncryptedKey[\s\S]*?<xenc:CipherValue>)[^<]*/,
        `$1${randomBytes(64).toString('base64')}`,
      );
      expect(reason(element(xml))).toMatch(/not the size of the key/);
    });

    it('a CipherValue that is not base64', () => {
      const xml = encryptAssertion(PLAIN, {
        certificatePem: sp.certificatePem,
        keyPlacement: 'sibling',
      }).replace(
        /(<xenc:EncryptedKey[\s\S]*?<xenc:CipherValue>)[^<]*/,
        '$1@@@@',
      );
      expect(reason(element(xml))).toMatch(/is not base64/);
    });

    it('an element that is not an EncryptedAssertion', () => {
      expect(reason(element(PLAIN))).toMatch(/not an EncryptedAssertion/);
    });

    it('a key that is not RSA', async () => {
      const { generateKeyPairSync } = await import('node:crypto');
      const ec = generateKeyPairSync('ec', {
        namedCurve: 'P-256',
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
      expect(
        reason(encrypted(), key({ privateKeyPem: ec.privateKey })),
      ).toMatch(/not RSA/);
    });
  });

  it('a wrong RSA 1.5 padding gives the same error as a wrong content key', () => {
    // Implicit rejection: a bad padding yields a random key, so the
    // failure is always at the content, never at the key.
    const xml = encryptAssertion(PLAIN, {
      certificatePem: otherSp.certificatePem,
      keyAlgorithm: ENC.rsa15,
    });
    expect(reason(element(xml), key({ allowRsa15: true }))).toMatch(
      /the ciphertext does not decrypt/,
    );
  });
});

describe('oaepDecode', () => {
  it('refuses an encoding with a wrong label hash', () => {
    const em = Buffer.alloc(256);
    em[0] = 0;
    randomBytes(255).copy(em, 1);
    expect(() => oaepDecode(em, 'sha256', 'sha1', Buffer.alloc(0))).toThrow(
      SamlDecryptionError,
    );
  });

  it('refuses an encoding too short for the digest', () => {
    expect(() =>
      oaepDecode(Buffer.alloc(40), 'sha256', 'sha1', Buffer.alloc(0)),
    ).toThrow(/OAEP decoding failed/);
  });
});

describe('inScopeNamespaces', () => {
  it('collects declarations from the element and its ancestors, nearest first', () => {
    const doc = parseStrictXml(
      '<a xmlns:x="urn:outer" xmlns:y="urn:y"><b xmlns:x="urn:inner"><c/></b></a>',
    );
    const c = doc.getElementsByTagName('c')[0];
    expect(Object.fromEntries(inScopeNamespaces(c))).toEqual({
      'xmlns:x': 'urn:inner',
      'xmlns:y': 'urn:y',
    });
  });
});
