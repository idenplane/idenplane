import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import {
  ENCRYPTED_ASSERTION_FAILED,
  SamlResponseError,
  SamlStatusError,
  decodeSamlResponse,
  verifySamlResponse,
  type SamlResponseExpectations,
} from './saml-response-verifier.js';
import {
  ENC,
  PERSISTENT,
  assertionXml,
  encryptAssertion,
  encryptElement,
  encodeResponse,
  makeFakeIdp,
  newId,
  responseXml,
  signElement,
  type FakeEncryptOptions,
  type FakeIdp,
  type FakeResponseOptions,
} from './__mocks__/fake-saml-idp.js';

/**
 * Every rule of the ACS's response verification, each with a response that
 * breaks it, signed for real by keys made here. Where an attack keeps a
 * cryptographically valid signature (signature wrapping), the test shows
 * a bare xml-crypto check would accept it: what refuses it is the
 * verifier's own guard.
 */

const SP_ENTITY = 'https://iam.example.com/realms/r/broker/okta/saml/metadata';
const ACS = 'https://iam.example.com/realms/r/broker/okta/saml/acs';
const REQUEST_ID = '_request-1';

let idp: FakeIdp;
let otherIdp: FakeIdp;
let rolledIdp: FakeIdp;

beforeAll(async () => {
  idp = await makeFakeIdp();
  otherIdp = await makeFakeIdp();
  rolledIdp = await makeFakeIdp();
});

const expect_ = (
  over: Partial<SamlResponseExpectations> = {},
): SamlResponseExpectations => ({
  idpEntityId: idp.entityId,
  spEntityId: SP_ENTITY,
  acsUrl: ACS,
  requestId: REQUEST_ID,
  certificates: [idp.certificatePem],
  wantAssertionsSigned: true,
  wantResponseSigned: false,
  allowSha1: false,
  clockSkewSeconds: 60,
  nameIdFormat: PERSISTENT,
  ...over,
});

const response = (over: Partial<FakeResponseOptions> = {}) =>
  responseXml({
    idp,
    spEntityId: SP_ENTITY,
    acsUrl: ACS,
    requestId: REQUEST_ID,
    attributes: {
      email: ['jane@example.com'],
      firstName: ['Jane'],
    },
    ...over,
  });

/** The verifier's refusal reason (the logged one). */
function refusal(xml: string, exp = expect_()): string {
  try {
    verifySamlResponse(xml, exp);
  } catch (err) {
    expect(err).toBeInstanceOf(SamlResponseError);
    return (err as SamlResponseError).reason;
  }
  throw new Error('the response was accepted');
}

/** A bare xml-crypto check of the first Signature in `xml`. */
function bareXmlCryptoAccepts(xml: string, certificatePem: string): boolean {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const signature = doc.getElementsByTagNameNS(
    'http://www.w3.org/2000/09/xmldsig#',
    'Signature',
  )[0];
  const sig = new SignedXml({ publicCert: certificatePem });
  sig.loadSignature(signature);
  try {
    return sig.checkSignature(xml);
  } catch {
    return false;
  }
}

describe('verifySamlResponse', () => {
  describe('accepts', () => {
    it('a response whose assertion is signed, read from the signed bytes', () => {
      const result = verifySamlResponse(response(), expect_());
      expect(result.nameId).toBe('user-123');
      expect(result.issuer).toBe(idp.entityId);
      expect(result.attributes['email']).toEqual(['jane@example.com']);
      expect(result.signed).toEqual({ response: false, assertion: true });
    });

    it('a response signed only on the Response, when assertions need not be signed', () => {
      const xml = response({ signAssertion: false, signResponse: true });
      const result = verifySamlResponse(
        xml,
        expect_({ wantAssertionsSigned: false, wantResponseSigned: true }),
      );
      expect(result.signed).toEqual({ response: true, assertion: false });
    });

    it('a response with both the Response and the Assertion signed', () => {
      const xml = response({ signResponse: true });
      const result = verifySamlResponse(
        xml,
        expect_({ wantResponseSigned: true }),
      );
      expect(result.signed).toEqual({ response: true, assertion: true });
    });

    it('a signature by any configured certificate (rollover)', () => {
      const xml = response({ signingKeyPem: rolledIdp.privateKeyPem });
      expect(() =>
        verifySamlResponse(
          xml,
          expect_({
            certificates: [idp.certificatePem, rolledIdp.certificatePem],
          }),
        ),
      ).not.toThrow();
    });

    it('times off by less than the allowed clock skew', () => {
      const now = Date.now();
      const xml = response({
        notBefore: new Date(now + 30_000),
        issueInstant: new Date(now + 30_000),
      });
      expect(() =>
        verifySamlResponse(xml, expect_({ clockSkewSeconds: 60 })),
      ).not.toThrow();
    });

    it('SHA-1 signatures only when explicitly allowed', () => {
      const xml = response({ sha1: true });
      expect(() =>
        verifySamlResponse(xml, expect_({ allowSha1: true })),
      ).not.toThrow();
    });
  });

  describe('Issuer, Audience, Destination, Recipient', () => {
    it('refuses an assertion from another issuer', () => {
      expect(refusal(response({ issuer: 'https://evil.example' }))).toMatch(
        /Assertion Issuer .* is not the identity provider/,
      );
    });

    it('refuses a Response Issuer that is not the IdP', () => {
      expect(
        refusal(response({ responseIssuer: 'https://evil.example' })),
      ).toMatch(/Response Issuer .* is not the identity provider/);
    });

    it('refuses an assertion for another audience', () => {
      expect(
        refusal(response({ audience: 'https://other-sp.example/metadata' })),
      ).toMatch(/the assertion is for .*, not/);
    });

    it('refuses a response for another destination', () => {
      expect(
        refusal(response({ destination: 'https://other-sp.example/acs' })),
      ).toMatch(/Destination .* is not/);
    });

    it('refuses a response without a Destination', () => {
      expect(refusal(response({ destination: null }))).toMatch(
        /Destination "" is not|Destination null|Destination/,
      );
    });

    it('refuses a bearer confirmation for another recipient', () => {
      expect(
        refusal(response({ recipient: 'https://other-sp.example/acs' })),
      ).toMatch(/Recipient .* is not/);
    });
  });

  describe('time', () => {
    it('refuses an expired assertion (Conditions NotOnOrAfter)', () => {
      const past = new Date(Date.now() - 10 * 60_000);
      expect(
        refusal(
          response({
            issueInstant: new Date(Date.now() - 20 * 60_000),
            notOnOrAfter: past,
          }),
        ),
      ).toMatch(/the assertion has expired/);
    });

    it('refuses an expired subject confirmation', () => {
      expect(
        refusal(
          response({
            confirmationNotOnOrAfter: new Date(Date.now() - 5 * 60_000),
          }),
        ),
      ).toMatch(/subject confirmation has expired/);
    });

    it('refuses an assertion not yet valid (beyond the skew)', () => {
      expect(
        refusal(response({ notBefore: new Date(Date.now() + 10 * 60_000) })),
      ).toMatch(/not yet valid/);
    });

    it('refuses a response issued in the future (beyond the skew)', () => {
      expect(
        refusal(response({ issueInstant: new Date(Date.now() + 10 * 60_000) })),
      ).toMatch(/issued in the future/);
    });
  });

  describe('InResponseTo', () => {
    it('refuses a response to another request', () => {
      expect(
        refusal(
          response({
            inResponseTo: '_other-request',
            confirmationInResponseTo: '_other-request',
          }),
        ),
      ).toMatch(/InResponseTo .* is not the request/);
    });

    it('refuses a signed assertion confirming another request, even if the unsigned Response names ours', () => {
      expect(
        refusal(response({ confirmationInResponseTo: '_other-request' })),
      ).toMatch(/SubjectConfirmationData InResponseTo/);
    });

    it('refuses an unsolicited (IdP-initiated) response', () => {
      expect(refusal(response({ inResponseTo: null }))).toMatch(
        /no InResponseTo/,
      );
    });
  });

  describe('signatures', () => {
    it('refuses an unsigned assertion when signed assertions are required', () => {
      const xml = response({ signAssertion: false, signResponse: true });
      expect(refusal(xml)).toMatch(/Assertion is not signed/);
    });

    it('refuses an unsigned Response when a signed Response is required', () => {
      expect(
        refusal(response(), expect_({ wantResponseSigned: true })),
      ).toMatch(/Response is not signed/);
    });

    it('refuses a response with no signature at all, whatever the settings', () => {
      const xml = response({ signAssertion: false });
      expect(
        refusal(
          xml,
          expect_({ wantAssertionsSigned: false, wantResponseSigned: false }),
        ),
      ).toMatch(/neither the Response nor the Assertion is signed/);
    });

    it('refuses a signature by a certificate that is not configured', () => {
      const xml = response({ signingKeyPem: otherIdp.privateKeyPem });
      expect(refusal(xml)).toMatch(/does not verify with any configured/);
    });

    it('refuses a Response signature by another key even when the assertion is signed correctly', () => {
      // Response signed by an attacker, assertion by the IdP.
      const assertionId = newId();
      const responseId = newId();
      let assertion = assertionXml({
        idp,
        spEntityId: SP_ENTITY,
        acsUrl: ACS,
        requestId: REQUEST_ID,
        assertionId,
      });
      assertion = signElement(assertion, assertionId, idp.privateKeyPem);
      const unsigned =
        `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="${responseId}" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${ACS}" InResponseTo="${REQUEST_ID}">` +
        `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${idp.entityId}</saml:Issuer>` +
        `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
        assertion +
        `</samlp:Response>`;
      const xml = signElement(unsigned, responseId, otherIdp.privateKeyPem);
      expect(refusal(xml)).toMatch(/Response signature does not verify/);
    });

    it('refuses a signed assertion whose content was changed', () => {
      const xml = response().replace('user-123', 'admin');
      expect(refusal(xml)).toMatch(/does not verify/);
    });

    it('ignores a certificate in KeyInfo: only configured certificates count', () => {
      // The attacker signs with their own key; xml-crypto puts their
      // certificate in KeyInfo. It must not be used.
      const xml = response({ signingKeyPem: otherIdp.privateKeyPem });
      expect(refusal(xml)).toMatch(/does not verify/);
    });
  });

  describe('SHA-1', () => {
    it('refuses an RSA-SHA1 signature unless allowed', () => {
      const xml = response({ sha1: true });
      try {
        verifySamlResponse(xml, expect_());
        throw new Error('accepted');
      } catch (err) {
        expect(err).toBeInstanceOf(SamlResponseError);
        expect((err as SamlResponseError).reason).toMatch(
          /signature algorithm .*rsa-sha1.* is not allowed/,
        );
        expect((err as SamlResponseError).publicMessage).toMatch(/SHA-1/);
      }
    });

    it('refuses an HMAC signature algorithm (public key as HMAC secret)', () => {
      const xml = response().replace(
        'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
        'http://www.w3.org/2000/09/xmldsig#hmac-sha1',
      );
      expect(refusal(xml)).toMatch(/hmac-sha1.* is not allowed/);
    });
  });

  describe('XML signature wrapping (XSW)', () => {
    it('refuses an evil assertion presented with the signed one hidden in Extensions', () => {
      const good = response();
      const doc = new DOMParser().parseFromString(good, 'text/xml');
      const root = doc.documentElement;
      const signedAssertion = root.getElementsByTagNameNS(
        'urn:oasis:names:tc:SAML:2.0:assertion',
        'Assertion',
      )[0];
      // Move the signed assertion into samlp:Extensions...
      const ext = doc.createElementNS(
        'urn:oasis:names:tc:SAML:2.0:protocol',
        'samlp:Extensions',
      );
      root.removeChild(signedAssertion);
      ext.appendChild(signedAssertion);
      const status = root.getElementsByTagNameNS(
        'urn:oasis:names:tc:SAML:2.0:protocol',
        'Status',
      )[0];
      root.insertBefore(ext, status);
      // ...and present an unsigned one naming the attacker's choice.
      const evil = new DOMParser().parseFromString(
        assertionXml({
          idp,
          spEntityId: SP_ENTITY,
          acsUrl: ACS,
          requestId: REQUEST_ID,
          assertionId: newId(),
          nameId: 'admin',
        }),
        'text/xml',
      ).documentElement;
      root.appendChild(doc.importNode(evil, true));
      const wrapped = new XMLSerializer().serializeToString(doc);
      // The signature itself is still valid:
      expect(bareXmlCryptoAccepts(wrapped, idp.certificatePem)).toBe(true);
      expect(refusal(wrapped)).toMatch(
        /signature on an element other than the Response or the Assertion/,
      );
    });

    it('refuses an evil assertion carrying a signature that references the hidden signed one', () => {
      // XSW variant: the presented assertion has a Signature moved from the
      // genuine assertion (which now sits in Advice), its Reference still
      // pointing at the genuine one.
      const goodId = newId();
      const good = signElement(
        assertionXml({
          idp,
          spEntityId: SP_ENTITY,
          acsUrl: ACS,
          requestId: REQUEST_ID,
          assertionId: goodId,
        }),
        goodId,
        idp.privateKeyPem,
      );
      const goodDoc = new DOMParser().parseFromString(good, 'text/xml');
      const sigEl = goodDoc.getElementsByTagNameNS(
        'http://www.w3.org/2000/09/xmldsig#',
        'Signature',
      )[0];
      goodDoc.documentElement.removeChild(sigEl);
      const goodNoSig = new XMLSerializer().serializeToString(goodDoc);
      const evilId = newId();
      const evil = assertionXml({
        idp,
        spEntityId: SP_ENTITY,
        acsUrl: ACS,
        requestId: REQUEST_ID,
        assertionId: evilId,
        nameId: 'admin',
      });
      const evilDoc = new DOMParser().parseFromString(evil, 'text/xml');
      const issuer = evilDoc.getElementsByTagNameNS(
        'urn:oasis:names:tc:SAML:2.0:assertion',
        'Issuer',
      )[0];
      evilDoc.documentElement.insertBefore(
        evilDoc.importNode(sigEl, true),
        issuer.nextSibling,
      );
      const conditions = evilDoc.getElementsByTagNameNS(
        'urn:oasis:names:tc:SAML:2.0:assertion',
        'Conditions',
      )[0];
      const advice = evilDoc.createElementNS(
        'urn:oasis:names:tc:SAML:2.0:assertion',
        'saml:Advice',
      );
      advice.appendChild(
        evilDoc.importNode(
          new DOMParser().parseFromString(goodNoSig, 'text/xml')
            .documentElement,
          true,
        ),
      );
      conditions.parentNode!.insertBefore(advice, conditions.nextSibling);
      const wrappedAssertion = new XMLSerializer().serializeToString(evilDoc);
      const wrapped =
        `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="${newId()}" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${ACS}" InResponseTo="${REQUEST_ID}">` +
        `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
        wrappedAssertion +
        `</samlp:Response>`;
      expect(bareXmlCryptoAccepts(wrapped, idp.certificatePem)).toBe(true);
      expect(refusal(wrapped)).toMatch(/references .*, not the Assertion/);
    });

    it('refuses a second assertion next to the signed one', () => {
      const good = response({ signAssertion: false, signResponse: true });
      const extra = assertionXml({
        idp,
        spEntityId: SP_ENTITY,
        acsUrl: ACS,
        requestId: REQUEST_ID,
        assertionId: newId(),
        nameId: 'admin',
      });
      const wrapped = good.replace(
        '</samlp:Response>',
        `${extra}</samlp:Response>`,
      );
      expect(
        refusal(
          wrapped,
          expect_({ wantAssertionsSigned: false, wantResponseSigned: true }),
        ),
      ).toMatch(/"Assertion" is repeated in Response/);
    });

    it('refuses a duplicated ID (the signed and the presented element sharing it)', () => {
      const good = response();
      const id = /<saml:Assertion [^>]*ID="([^"]+)"/.exec(good)![1];
      const evil = assertionXml({
        idp,
        spEntityId: SP_ENTITY,
        acsUrl: ACS,
        requestId: REQUEST_ID,
        assertionId: id,
        nameId: 'admin',
      });
      const wrapped = good.replace(
        '<samlp:Status>',
        `<samlp:Extensions>${evil}</samlp:Extensions><samlp:Status>`,
      );
      expect(refusal(wrapped)).toMatch(/is used more than once/);
    });
  });

  describe('encrypted assertions', () => {
    let spKey: FakeIdp;
    let otherSpKey: FakeIdp;
    beforeAll(async () => {
      spKey = await makeFakeIdp('sp-encryption');
      otherSpKey = await makeFakeIdp('other-sp-encryption');
    });

    const decrypting = (
      over: Partial<SamlResponseExpectations> = {},
    ): SamlResponseExpectations =>
      expect_({
        decryption: {
          privateKeyPem: spKey.privateKeyPem,
          allowRsa15: false,
          recipient: SP_ENTITY,
        },
        ...over,
      });
    const toSp = (over: Partial<FakeEncryptOptions> = {}) => ({
      certificatePem: spKey.certificatePem,
      ...over,
    });
    /** The error for a refused response. */
    function failure(xml: string, exp: SamlResponseExpectations) {
      try {
        verifySamlResponse(xml, exp);
      } catch (err) {
        expect(err).toBeInstanceOf(SamlResponseError);
        return err as SamlResponseError;
      }
      throw new Error('the response was accepted');
    }
    const ASSERTION = /<saml:Assertion [\s\S]*<\/saml:Assertion>/;
    /** A response whose assertion is replaced by `plaintext`, encrypted. */
    const carrying = (
      plaintext: string,
      over: Partial<FakeEncryptOptions> = {},
    ) =>
      response().replace(ASSERTION, () =>
        encryptAssertion(plaintext, toSp(over)),
      );
    const signedAssertion = (over: Partial<FakeResponseOptions> = {}) =>
      ASSERTION.exec(response(over))![0];

    it('accepts a signed assertion, encrypted, in an unsigned response', () => {
      const result = verifySamlResponse(
        response({ encrypt: toSp(), nameId: 'jane' }),
        decrypting(),
      );
      expect(result).toMatchObject({
        nameId: 'jane',
        encrypted: true,
        signed: { response: false, assertion: true },
      });
      expect(result.attributes.email).toEqual(['jane@example.com']);
    });

    it('accepts an unsigned assertion, encrypted, in a signed response', () => {
      const result = verifySamlResponse(
        response({ encrypt: toSp(), signAssertion: false, signResponse: true }),
        decrypting({ wantAssertionsSigned: false }),
      );
      expect(result).toMatchObject({
        encrypted: true,
        signed: { response: true, assertion: false },
      });
    });

    it('accepts AES-CBC with xmlenc11 rsa-oaep (SHA-256), the key next to the data', () => {
      const result = verifySamlResponse(
        response({
          encrypt: toSp({
            dataAlgorithm: ENC.aes128cbc,
            keyAlgorithm: ENC.rsaOaep,
            digest: 'sha256',
            mgf: 'sha256',
            keyPlacement: 'sibling',
          }),
        }),
        decrypting(),
      );
      expect(result.encrypted).toBe(true);
    });

    it('accepts RSA 1.5 key transport only when the provider allows it', () => {
      const xml = response({ encrypt: toSp({ keyAlgorithm: ENC.rsa15 }) });
      expect(failure(xml, decrypting()).reason).toMatch(
        /rsa-1_5\) is not allowed/,
      );
      const allowed = decrypting();
      allowed.decryption!.allowRsa15 = true;
      expect(verifySamlResponse(xml, allowed).encrypted).toBe(true);
    });

    it('accepts an EncryptedAssertion whose prefixes are declared on the Response', () => {
      const xml = response({ encrypt: toSp() })
        .replace(
          '<samlp:Response ',
          '<samlp:Response xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ',
        )
        .replace(
          '<saml:EncryptedAssertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">',
          '<saml:EncryptedAssertion>',
        );
      expect(verifySamlResponse(xml, decrypting()).encrypted).toBe(true);
    });

    it('never accepts an unsigned assertion because it was encrypted', () => {
      // Anyone can encrypt to the SP's public key.
      const xml = response({ encrypt: toSp(), signAssertion: false });
      const err = failure(xml, decrypting({ wantAssertionsSigned: false }));
      expect(err.reason).toMatch(
        /neither the Response nor the decrypted Assertion/,
      );
      expect(err.publicMessage).toBe(ENCRYPTED_ASSERTION_FAILED);
    });

    it('gives one message for every failure before the plaintext is authenticated', () => {
      const tampered = response({
        encrypt: toSp({ keyPlacement: 'sibling' }),
      }).replace(
        /(<xenc:CipherData><xenc:CipherValue>)([^<]{40})/,
        (_m, open: string, body: string) =>
          open +
          (body[30] === 'A'
            ? body.slice(0, 30) + 'B'
            : body.slice(0, 30) + 'A') +
          body.slice(31),
      );
      const wrongKey = response({
        encrypt: { certificatePem: otherSpKey.certificatePem },
      });
      const notSigned = response({ encrypt: toSp(), signAssertion: false });
      const badSignature = response({
        encrypt: toSp(),
        signingKeyPem: otherIdp.privateKeyPem,
      });
      const twoAssertions = carrying(signedAssertion() + signedAssertion());
      const messages = [
        tampered,
        wrongKey,
        notSigned,
        badSignature,
        twoAssertions,
      ].map((xml) => failure(xml, decrypting({ wantAssertionsSigned: false })));
      expect(new Set(messages.map((e) => e.publicMessage))).toEqual(
        new Set([ENCRYPTED_ASSERTION_FAILED]),
      );
      // The logged reasons still tell them apart.
      expect(new Set(messages.map((e) => e.reason)).size).toBe(messages.length);
    });

    it('says why a ciphertext does not decrypt once the Response signature is checked', () => {
      const xml = response({
        encrypt: { certificatePem: otherSpKey.certificatePem },
        signAssertion: false,
        signResponse: true,
      });
      const err = failure(xml, decrypting({ wantAssertionsSigned: false }));
      expect(err.publicMessage).toMatch(
        /could not be decrypted\. Check that it encrypts/,
      );
    });

    it('checks the Response signature before decrypting anything', () => {
      const xml = response({
        encrypt: toSp(),
        signAssertion: false,
        signResponse: true,
        signingKeyPem: otherIdp.privateKeyPem,
      });
      // With an SP key that cannot decrypt anything, the refusal is still
      // the signature's.
      const exp = decrypting({ wantAssertionsSigned: false });
      exp.decryption!.privateKeyPem = otherSpKey.privateKeyPem;
      expect(failure(xml, exp).publicMessage).toMatch(/signature is not valid/);
    });

    it('refuses an EncryptedAssertion swapped into a signed Response', () => {
      const xml = response({
        encrypt: toSp(),
        signAssertion: false,
        signResponse: true,
      });
      const forged = encryptAssertion(
        ASSERTION.exec(response({ signAssertion: false, nameId: 'admin' }))![0],
        toSp(),
      );
      const swapped = xml.replace(
        /<saml:EncryptedAssertion[\s\S]*<\/saml:EncryptedAssertion>/,
        () => forged,
      );
      expect(
        failure(swapped, decrypting({ wantAssertionsSigned: false }))
          .publicMessage,
      ).toMatch(/signature is not valid/);
    });

    it('refuses the signed EncryptedAssertion moved aside and a forged one put in its place (XSW)', () => {
      const xml = response({
        encrypt: toSp(),
        signAssertion: false,
        signResponse: true,
      });
      const original =
        /<saml:EncryptedAssertion[\s\S]*<\/saml:EncryptedAssertion>/.exec(
          xml,
        )![0];
      const forged = encryptAssertion(
        ASSERTION.exec(response({ signAssertion: false, nameId: 'admin' }))![0],
        toSp(),
      );
      const wrapped = xml.replace(
        original,
        () => `<samlp:Extensions>${original}</samlp:Extensions>${forged}`,
      );
      expect(
        failure(wrapped, decrypting({ wantAssertionsSigned: false })).reason,
      ).toMatch(
        /EncryptedAssertion is not a child of the Response|out of order|Extensions/,
      );
    });

    it('refuses a plaintext holding more than one Assertion', () => {
      const xml = carrying(
        signedAssertion() +
          ASSERTION.exec(
            response({ signAssertion: false, nameId: 'admin' }),
          )![0],
      );
      expect(failure(xml, decrypting()).reason).toMatch(
        /does not hold exactly one Assertion/,
      );
    });

    it('refuses a forged Assertion wrapping a validly signed one in its plaintext', () => {
      const genuine = signedAssertion();
      const forged = ASSERTION.exec(
        response({ signAssertion: false, nameId: 'admin' }),
      )![0].replace('</saml:Issuer>', () => `</saml:Issuer>${genuine}`);
      const err = failure(carrying(forged), decrypting());
      expect(err.reason).toMatch(
        /signature on an element other than the Assertion|out of order|unexpected/i,
      );
      expect(err.publicMessage).toBe(ENCRYPTED_ASSERTION_FAILED);
    });

    it('refuses an EncryptedAssertion nested in the plaintext', () => {
      const inner = encryptAssertion(signedAssertion(), toSp());
      const err = failure(carrying(inner), decrypting());
      expect(err.reason).toMatch(
        /EncryptedAssertion is not a child of the Response/,
      );
      expect(err.publicMessage).toBe(ENCRYPTED_ASSERTION_FAILED);
    });

    it('refuses a DTD inside the plaintext', () => {
      const err = failure(
        carrying(`<!DOCTYPE x [<!ENTITY e "boom">]>${signedAssertion()}`),
        decrypting(),
      );
      expect(err.publicMessage).toBe(ENCRYPTED_ASSERTION_FAILED);
    });

    it('refuses a response with both an Assertion and an EncryptedAssertion', () => {
      const plain = signedAssertion();
      const xml = response({ encrypt: toSp() }).replace(
        '</samlp:Response>',
        () => `${plain}</samlp:Response>`,
      );
      expect(failure(xml, decrypting()).reason).toMatch(
        /both an Assertion and an EncryptedAssertion|repeated|out of order/,
      );
    });

    it('refuses an encrypted assertion when no SP key is set up, saying what to do', () => {
      const err = failure(response({ encrypt: toSp() }), expect_());
      expect(err.publicMessage).toMatch(
        /Download Idenplane’s SP metadata again/,
      );
    });

    it('refuses a plain assertion when encrypted assertions are required', () => {
      const err = failure(
        response(),
        decrypting({ wantAssertionsEncrypted: true }),
      );
      expect(err.publicMessage).toMatch(/requires encrypted assertions/);
    });

    describe('EncryptedID and EncryptedAttribute', () => {
      const PART_FAILED =
        /encrypted NameID or attributes could not be decrypted/;

      it('reads the NameID of an EncryptedID in a signed assertion', () => {
        const result = verifySamlResponse(
          response({ nameId: 'jane', encryptNameId: toSp() }),
          decrypting(),
        );
        expect(result.nameId).toBe('jane');
        expect(result.nameIdFormat).toBe(PERSISTENT);
        expect(result.attributes['email']).toEqual(['jane@example.com']);
        expect(result.encrypted).toBe(false);
      });

      it('reads the attributes of EncryptedAttributes, with any key transport and cipher', () => {
        for (const enc of [
          toSp(),
          toSp({ dataAlgorithm: ENC.aes128cbc, keyPlacement: 'sibling' }),
          toSp({ keyAlgorithm: ENC.rsaOaep, digest: 'sha256', mgf: 'sha256' }),
        ]) {
          const result = verifySamlResponse(
            response({ encryptAttributes: enc }),
            decrypting(),
          );
          expect(result.attributes['email']).toEqual(['jane@example.com']);
          expect(result.attributes['firstName']).toEqual(['Jane']);
        }
      });

      it('reads them inside an encrypted assertion, and with a signed Response only', () => {
        const inEncrypted = verifySamlResponse(
          response({
            nameId: 'jane',
            encryptNameId: toSp(),
            encryptAttributes: toSp(),
            encrypt: toSp(),
          }),
          decrypting(),
        );
        expect(inEncrypted.nameId).toBe('jane');
        expect(inEncrypted.attributes['firstName']).toEqual(['Jane']);
        expect(inEncrypted.encrypted).toBe(true);

        const responseSigned = verifySamlResponse(
          response({
            nameId: 'jane',
            encryptNameId: toSp(),
            signAssertion: false,
            signResponse: true,
          }),
          decrypting({ wantAssertionsSigned: false }),
        );
        expect(responseSigned.nameId).toBe('jane');
      });

      it('refuses an EncryptedID when no SP key is set up, saying what to do', () => {
        const err = failure(response({ encryptNameId: toSp() }), expect_());
        expect(err.publicMessage).toMatch(
          /Download Idenplane’s SP metadata again/,
        );
      });

      it('checks the signature before decrypting: a swapped EncryptedID is a signature failure', () => {
        const xml = response({ nameId: 'jane', encryptNameId: toSp() });
        const forged = encryptElement(
          `<saml:NameID Format="${PERSISTENT}">admin</saml:NameID>`,
          toSp(),
          'EncryptedID',
        );
        const swapped = xml.replace(
          /<saml:EncryptedID[\s\S]*<\/saml:EncryptedID>/,
          () => forged,
        );
        // With an SP key that decrypts nothing, the refusal is still the
        // signature's.
        const exp = decrypting();
        exp.decryption!.privateKeyPem = otherSpKey.privateKeyPem;
        expect(failure(swapped, exp).publicMessage).toMatch(
          /signature is not valid/,
        );
      });

      it('gives one message for every failure of a part, and logs each reason', () => {
        /** A signed assertion whose NameID is this plaintext, encrypted. */
        const withPart = (plaintext: string) => {
          const id = newId();
          const assertion = signElement(
            assertionXml({
              idp,
              spEntityId: SP_ENTITY,
              acsUrl: ACS,
              requestId: REQUEST_ID,
              assertionId: id,
            }).replace(/<saml:NameID[^>]*>[^<]*<\/saml:NameID>/, () =>
              encryptElement(plaintext, toSp(), 'EncryptedID'),
            ),
            id,
            idp.privateKeyPem,
          );
          return response({ signAssertion: false }).replace(
            ASSERTION,
            () => assertion,
          );
        };
        const wrongKey = response({
          encryptNameId: { certificatePem: otherSpKey.certificatePem },
        });
        const messages = [
          wrongKey,
          withPart('<saml:NameID>a</saml:NameID><saml:NameID>b</saml:NameID>'),
          withPart('<saml:NameID>a</saml:NameID> and more'),
          withPart('<saml:NameID>a<!-- b --></saml:NameID>'),
          withPart(
            `<saml:NameID>${encryptElement('<saml:NameID>a</saml:NameID>', toSp(), 'EncryptedID')}</saml:NameID>`,
          ),
        ].map((xml) => failure(xml, decrypting()));
        expect(new Set(messages.map((e) => e.publicMessage))).toEqual(
          new Set([messages[0].publicMessage]),
        );
        expect(messages[0].publicMessage).toMatch(PART_FAILED);
        expect(new Set(messages.map((e) => e.reason)).size).toBe(
          messages.length,
        );
        // A good one, built the same way, passes.
        expect(
          verifySamlResponse(
            withPart(`<saml:NameID Format="${PERSISTENT}">jane</saml:NameID>`),
            decrypting(),
          ).nameId,
        ).toBe('jane');
      });

      it('refuses an EncryptedID outside the Subject before any other check', () => {
        const part = encryptElement(
          '<saml:NameID>x</saml:NameID>',
          toSp(),
          'EncryptedID',
        );
        const xml = response().replace(
          '</saml:Conditions>',
          () => `</saml:Conditions><saml:Advice>${part}</saml:Advice>`,
        );
        expect(failure(xml, decrypting()).reason).toMatch(
          /EncryptedID outside Subject or SubjectConfirmation/,
        );
      });

      it('refuses xenc:EncryptedData that is not in an encrypted SAML element', () => {
        const xml = response().replace(
          '</saml:Conditions>',
          () =>
            '</saml:Conditions><saml:Advice><xenc:EncryptedData xmlns:xenc="http://www.w3.org/2001/04/xmlenc#"/></saml:Advice>',
        );
        expect(failure(xml, decrypting()).reason).toMatch(
          /EncryptedData outside an encrypted SAML element/,
        );
      });

      it('refuses a Subject with both a NameID and an EncryptedID', () => {
        const xml = response({ encryptNameId: toSp() }).replace(
          '<saml:Subject>',
          '<saml:Subject><saml:NameID>other</saml:NameID>',
        );
        // The assertion signature no longer matches either: whichever check
        // comes first, the response is refused.
        expect(() => verifySamlResponse(xml, decrypting())).toThrow(
          SamlResponseError,
        );
      });
    });
  });

  describe('other refusals', () => {
    it('reports a non-Success status as a status error', () => {
      const xml = response({
        status: 'urn:oasis:names:tc:SAML:2.0:status:Responder',
        signAssertion: false,
      });
      expect(() => verifySamlResponse(xml, expect_())).toThrow(SamlStatusError);
    });

    it('refuses a DTD (no XXE)', () => {
      const xml =
        '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>' +
        response();
      expect(refusal(xml)).toMatch(/DTD/);
    });

    it('refuses comments (NameID comment truncation)', () => {
      const xml = response({ nameId: 'user-123' }).replace(
        'user-123</saml:NameID>',
        'user<!---->-123</saml:NameID>',
      );
      expect(refusal(xml)).toMatch(/comment/);
    });

    it('refuses a NameID in another format than configured', () => {
      const xml = response({
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      });
      expect(refusal(xml)).toMatch(/NameID Format .* is not the configured/);
    });

    it('refuses an assertion without an AudienceRestriction', () => {
      expect(refusal(response({ audience: null }))).toMatch(
        /Conditions has no AudienceRestriction/,
      );
    });

    it('refuses a SAMLResponse that is not base64', () => {
      expect(() => decodeSamlResponse('<xml/>')).toThrow(SamlResponseError);
      expect(() => decodeSamlResponse(undefined)).toThrow(SamlResponseError);
    });

    it('decodes base64 with line breaks', () => {
      const xml = '<a/>';
      const b64 = encodeResponse(xml);
      expect(decodeSamlResponse(`${b64}\r\n`)).toBe(xml);
    });
  });
});
