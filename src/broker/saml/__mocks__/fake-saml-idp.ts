import {
  X509Certificate,
  constants,
  createCipheriv,
  createHash,
  generateKeyPairSync,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';
import { SignedXml } from 'xml-crypto';
import { spCertificatePem } from '../saml-sp-credentials.js';

/**
 * A SAML identity provider for tests: a real RSA key and X.509 certificate
 * made here (no checked-in keys), and responses signed with them as an IdP
 * signs them. Used by the broker's unit tests and the e2e test.
 */

export const RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
export const RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
export const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
export const SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1';
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
export const PERSISTENT =
  'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent';

export interface FakeIdp {
  entityId: string;
  privateKeyPem: string;
  certificatePem: string;
}

/** A new IdP key pair and self-signed certificate. */
export async function makeFakeIdp(
  entityId = 'https://idp.example.test/saml',
  modulusLength = 2048,
): Promise<FakeIdp> {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const certificatePem = await spCertificatePem(
    {
      kid: randomBytes(8).toString('hex'),
      algorithm: 'RS256',
      publicKey,
      privateKey,
      createdAt: new Date(),
    },
    'fake-idp',
  );
  return { entityId, privateKeyPem: privateKey, certificatePem };
}

export interface FakeResponseOptions {
  idp: FakeIdp;
  spEntityId: string;
  acsUrl: string;
  requestId: string;
  nameId?: string;
  nameIdFormat?: string | null;
  attributes?: Record<string, string[]>;
  responseId?: string;
  assertionId?: string;
  /** Assertion Issuer (default: the IdP's entity ID). */
  issuer?: string;
  /** Response Issuer; null leaves it out. */
  responseIssuer?: string | null;
  /** null leaves it out. */
  destination?: string | null;
  recipient?: string;
  /** null leaves the AudienceRestriction out. */
  audience?: string | null;
  /** Response InResponseTo; null leaves it out. */
  inResponseTo?: string | null;
  /** SubjectConfirmationData InResponseTo. */
  confirmationInResponseTo?: string;
  issueInstant?: Date;
  notBefore?: Date;
  notOnOrAfter?: Date;
  confirmationNotOnOrAfter?: Date;
  status?: string;
  signAssertion?: boolean;
  signResponse?: boolean;
  /** Sign with this key instead of the IdP's. */
  signingKeyPem?: string;
  sha1?: boolean;
  /** Raw XML placed in the Assertion after the AuthnStatement. */
  extraStatements?: string;
  /** Encrypt the (signed) assertion to this SP encryption certificate. */
  encrypt?: FakeEncryptOptions;
  /** Send the NameID as an EncryptedID, encrypted so. */
  encryptNameId?: FakeEncryptOptions;
  /** Send every attribute as an EncryptedAttribute, encrypted so. */
  encryptAttributes?: FakeEncryptOptions;
}

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const newId = () => `_${randomBytes(16).toString('hex')}`;

/** The unsigned Assertion element. */
export function assertionXml(
  o: FakeResponseOptions & { assertionId: string },
): string {
  const now = o.issueInstant ?? new Date();
  const notBefore = o.notBefore ?? new Date(now.getTime() - 60_000);
  const notOnOrAfter = o.notOnOrAfter ?? new Date(now.getTime() + 5 * 60_000);
  const scdNotOnOrAfter =
    o.confirmationNotOnOrAfter ?? new Date(now.getTime() + 5 * 60_000);
  const format =
    o.nameIdFormat === null
      ? ''
      : ` Format="${esc(o.nameIdFormat ?? PERSISTENT)}"`;
  const attrs = Object.entries(o.attributes ?? {})
    .map(([name, values]) => {
      const attribute = `<saml:Attribute Name="${esc(name)}">${values
        .map(
          (v) =>
            `<saml:AttributeValue xsi:type="xs:string">${esc(v)}</saml:AttributeValue>`,
        )
        .join('')}</saml:Attribute>`;
      // Encrypted, the Attribute declares the namespaces it uses, as
      // OpenSAML serializes it: the signed (exclusive C14N) assertion no
      // longer declares xs and xsi once nothing outside the ciphertext
      // uses them.
      return o.encryptAttributes
        ? encryptElement(
            attribute.replace(
              '<saml:Attribute ',
              `<saml:Attribute xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" `,
            ),
            o.encryptAttributes,
            'EncryptedAttribute',
          )
        : attribute;
    })
    .join('');
  const nameId = `<saml:NameID${format}>${esc(o.nameId ?? 'user-123')}</saml:NameID>`;
  return (
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ID="${o.assertionId}" Version="2.0" IssueInstant="${now.toISOString()}">` +
    `<saml:Issuer>${esc(o.issuer ?? o.idp.entityId)}</saml:Issuer>` +
    `<saml:Subject>${o.encryptNameId ? encryptElement(nameId, o.encryptNameId, 'EncryptedID') : nameId}` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData InResponseTo="${esc(o.confirmationInResponseTo ?? o.requestId)}" NotOnOrAfter="${scdNotOnOrAfter.toISOString()}" Recipient="${esc(o.recipient ?? o.acsUrl)}"/>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${notBefore.toISOString()}" NotOnOrAfter="${notOnOrAfter.toISOString()}">` +
    (o.audience === null
      ? ''
      : `<saml:AudienceRestriction><saml:Audience>${esc(o.audience ?? o.spEntityId)}</saml:Audience></saml:AudienceRestriction>`) +
    `</saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="${o.assertionId}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    (o.extraStatements ?? '') +
    (attrs
      ? `<saml:AttributeStatement>${attrs}</saml:AttributeStatement>`
      : '') +
    `</saml:Assertion>`
  );
}

/**
 * Signs the element with ID `id` in `xml`, the Signature placed right
 * after that element's Issuer (as the schema requires).
 */
export function signElement(
  xml: string,
  id: string,
  keyPem: string,
  sha1 = false,
): string {
  const sig = new SignedXml({
    privateKey: keyPem,
    signatureAlgorithm: sha1 ? RSA_SHA1 : RSA_SHA256,
    canonicalizationAlgorithm: EXC_C14N,
  });
  sig.addReference({
    xpath: `//*[@ID='${id}']`,
    digestAlgorithm: sha1 ? SHA1 : SHA256,
    transforms: [ENVELOPED, EXC_C14N],
  });
  sig.computeSignature(xml, {
    location: {
      reference: `//*[@ID='${id}']/*[local-name(.)='Issuer']`,
      action: 'after',
    },
  });
  return sig.getSignedXml();
}

/** A Response as an IdP posts it, signed as the options say. */
export function responseXml(o: FakeResponseOptions): string {
  const responseId = o.responseId ?? newId();
  const assertionId = o.assertionId ?? newId();
  const key = o.signingKeyPem ?? o.idp.privateKeyPem;
  let assertion = assertionXml({ ...o, assertionId });
  if (o.signAssertion ?? true) {
    assertion = signElement(assertion, assertionId, key, o.sha1);
  }
  if (o.encrypt) assertion = encryptAssertion(assertion, o.encrypt);
  const now = o.issueInstant ?? new Date();
  const destination =
    o.destination === null
      ? ''
      : ` Destination="${esc(o.destination ?? o.acsUrl)}"`;
  const inResponseTo =
    o.inResponseTo === null
      ? ''
      : ` InResponseTo="${esc(o.inResponseTo ?? o.requestId)}"`;
  const responseIssuer =
    o.responseIssuer === null
      ? ''
      : `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${esc(o.responseIssuer ?? o.idp.entityId)}</saml:Issuer>`;
  let xml =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="${responseId}" Version="2.0" IssueInstant="${now.toISOString()}"${destination}${inResponseTo}>` +
    responseIssuer +
    `<samlp:Status><samlp:StatusCode Value="${esc(o.status ?? 'urn:oasis:names:tc:SAML:2.0:status:Success')}"/></samlp:Status>` +
    assertion +
    `</samlp:Response>`;
  if (o.signResponse) {
    xml = signElement(xml, responseId, key, o.sha1);
  }
  return xml;
}

/** The SAMLResponse form value. */
export const encodeResponse = (xml: string) =>
  Buffer.from(xml, 'utf-8').toString('base64');

// ─── ASSERTION ENCRYPTION (as an IdP encrypts) ─────────

const XENC = 'http://www.w3.org/2001/04/xmlenc#';
const XENC11 = 'http://www.w3.org/2009/xmlenc11#';
const DSIG = 'http://www.w3.org/2000/09/xmldsig#';

export const ENC = {
  aes128gcm: `${XENC11}aes128-gcm`,
  aes256gcm: `${XENC11}aes256-gcm`,
  aes128cbc: `${XENC}aes128-cbc`,
  aes256cbc: `${XENC}aes256-cbc`,
  tripleDes: `${XENC}tripledes-cbc`,
  rsaOaepMgf1p: `${XENC}rsa-oaep-mgf1p`,
  rsaOaep: `${XENC11}rsa-oaep`,
  rsa15: `${XENC}rsa-1_5`,
} as const;

const HASH_URI: Record<string, string> = {
  sha1: `${DSIG}sha1`,
  sha256: `${XENC}sha256`,
  sha512: `${XENC}sha512`,
};

export interface FakeEncryptOptions {
  /** The SP's encryption certificate (PEM). */
  certificatePem: string;
  /** Content algorithm URI (default AES-256-GCM). */
  dataAlgorithm?: string;
  /** Key transport URI (default rsa-oaep-mgf1p). */
  keyAlgorithm?: string;
  /** OAEP digest (default sha1; written as DigestMethod unless sha1). */
  digest?: 'sha1' | 'sha256' | 'sha512';
  /** xmlenc11#rsa-oaep MGF1 digest (default: none written, i.e. sha1). */
  mgf?: 'sha1' | 'sha256' | 'sha512';
  /** EncryptedKey inside EncryptedData/KeyInfo (default) or next to it. */
  keyPlacement?: 'keyinfo' | 'sibling';
  /** EncryptedKey Recipient attribute. */
  recipient?: string;
  /** Content key to use (default random of the cipher's length). */
  contentKey?: Buffer;
}

const CIPHERS: Record<string, { name: string; key: number; iv: number }> = {
  [ENC.aes128gcm]: { name: 'aes-128-gcm', key: 16, iv: 12 },
  [ENC.aes256gcm]: { name: 'aes-256-gcm', key: 32, iv: 12 },
  [ENC.aes128cbc]: { name: 'aes-128-cbc', key: 16, iv: 16 },
  [ENC.aes256cbc]: { name: 'aes-256-cbc', key: 32, iv: 16 },
};

function mgf1(seed: Buffer, length: number, hash: string): Buffer {
  const out: Buffer[] = [];
  for (let c = 0; Buffer.concat(out).length < length; c++) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(c);
    out.push(createHash(hash).update(seed).update(counter).digest());
  }
  return Buffer.concat(out).subarray(0, length);
}

/** RSAES-OAEP encryption with separate digest and MGF1 digest. */
function oaepEncrypt(
  key: X509Certificate['publicKey'],
  message: Buffer,
  digest: string,
  mgf: string,
): Buffer {
  const k = Math.ceil((key.asymmetricKeyDetails?.modulusLength ?? 0) / 8);
  const lHash = createHash(digest).digest();
  const hLen = lHash.length;
  const ps = Buffer.alloc(k - message.length - 2 * hLen - 2);
  const db = Buffer.concat([lHash, ps, Buffer.from([1]), message]);
  const seed = randomBytes(hLen);
  const dbMask = mgf1(seed, db.length, mgf);
  const maskedDb = Buffer.from(db.map((b, i) => b ^ dbMask[i]));
  const seedMask = mgf1(maskedDb, hLen, mgf);
  const maskedSeed = Buffer.from(seed.map((b, i) => b ^ seedMask[i]));
  const em = Buffer.concat([Buffer.from([0]), maskedSeed, maskedDb]);
  return publicEncrypt({ key, padding: constants.RSA_NO_PADDING }, em);
}

/** The content key encrypted as the options say (base64). */
function wrapKey(cek: Buffer, o: FakeEncryptOptions): string {
  const key = new X509Certificate(o.certificatePem).publicKey;
  const algorithm = o.keyAlgorithm ?? ENC.rsaOaepMgf1p;
  if (algorithm === ENC.rsa15) {
    return publicEncrypt(
      { key, padding: constants.RSA_PKCS1_PADDING },
      cek,
    ).toString('base64');
  }
  const digest = o.digest ?? 'sha1';
  const mgf = algorithm === ENC.rsaOaep ? (o.mgf ?? 'sha1') : 'sha1';
  if (digest === mgf) {
    return publicEncrypt(
      { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: digest },
      cek,
    ).toString('base64');
  }
  return oaepEncrypt(key, cek, digest, mgf).toString('base64');
}

/** An `xenc:EncryptedKey` for the options. */
function encryptedKeyXml(cek: Buffer, o: FakeEncryptOptions): string {
  const algorithm = o.keyAlgorithm ?? ENC.rsaOaepMgf1p;
  const digest =
    algorithm !== ENC.rsa15 && o.digest && o.digest !== 'sha1'
      ? `<ds:DigestMethod xmlns:ds="${DSIG}" Algorithm="${HASH_URI[o.digest]}"/>`
      : '';
  const mgf =
    algorithm === ENC.rsaOaep && o.mgf
      ? `<xenc11:MGF xmlns:xenc11="${XENC11}" Algorithm="${XENC11}mgf1${o.mgf}"/>`
      : '';
  const recipient = o.recipient ? ` Recipient="${esc(o.recipient)}"` : '';
  return (
    `<xenc:EncryptedKey xmlns:xenc="${XENC}"${recipient}>` +
    `<xenc:EncryptionMethod Algorithm="${algorithm}">${digest}${mgf}</xenc:EncryptionMethod>` +
    `<xenc:CipherData><xenc:CipherValue>${wrapKey(cek, o)}</xenc:CipherValue></xenc:CipherData>` +
    `</xenc:EncryptedKey>`
  );
}

/** Encrypts content bytes: IV, ciphertext and (GCM) tag, base64. */
export function encryptContent(
  plain: Buffer,
  dataAlgorithm: string,
  cek: Buffer,
): string {
  const c = CIPHERS[dataAlgorithm];
  const iv = randomBytes(c.iv);
  if (c.name.endsWith('gcm')) {
    const cipher = createCipheriv(c.name as 'aes-256-gcm', cek, iv);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64');
  }
  const cipher = createCipheriv(c.name, cek, iv);
  return Buffer.concat([iv, cipher.update(plain), cipher.final()]).toString(
    'base64',
  );
}

/**
 * `saml:EncryptedAssertion` holding `plaintext` (normally a signed
 * Assertion), encrypted to the SP's certificate as the options say.
 */
export function encryptAssertion(
  plaintext: string,
  o: FakeEncryptOptions,
): string {
  return encryptElement(plaintext, o, 'EncryptedAssertion');
}

/**
 * `saml:<element>` (EncryptedAssertion, EncryptedID or EncryptedAttribute)
 * holding `plaintext`, encrypted to the SP's certificate as the options say.
 */
export function encryptElement(
  plaintext: string,
  o: FakeEncryptOptions,
  element: 'EncryptedAssertion' | 'EncryptedID' | 'EncryptedAttribute',
): string {
  const dataAlgorithm = o.dataAlgorithm ?? ENC.aes256gcm;
  const cek = o.contentKey ?? randomBytes(CIPHERS[dataAlgorithm]?.key ?? 32);
  const content = CIPHERS[dataAlgorithm]
    ? encryptContent(Buffer.from(plaintext, 'utf-8'), dataAlgorithm, cek)
    : randomBytes(64).toString('base64');
  const key = encryptedKeyXml(cek, o);
  const inline = (o.keyPlacement ?? 'keyinfo') === 'keyinfo';
  return (
    `<saml:${element} xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">` +
    `<xenc:EncryptedData xmlns:xenc="${XENC}" Type="${XENC}Element">` +
    `<xenc:EncryptionMethod Algorithm="${dataAlgorithm}"/>` +
    (inline ? `<ds:KeyInfo xmlns:ds="${DSIG}">${key}</ds:KeyInfo>` : '') +
    `<xenc:CipherData><xenc:CipherValue>${content}</xenc:CipherValue></xenc:CipherData>` +
    `</xenc:EncryptedData>` +
    (inline ? '' : key) +
    `</saml:${element}>`
  );
}
