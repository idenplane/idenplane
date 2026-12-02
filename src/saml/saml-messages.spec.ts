import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import {
  buildLogoutRequest,
  buildLogoutResponse,
  postBindingCsp,
  postBindingPage,
  readLogoutRequest,
  readLogoutResponse,
  redirectBindingUrl,
  signEnveloped,
  STATUS_PARTIAL_LOGOUT,
  STATUS_SUCCESS,
} from './saml-messages.js';
import {
  SamlRequestError,
  parseRedirectQuery,
  parseStrictXml,
  verifyRedirectSignature,
  verifySignedRoot,
} from './saml-request-verifier.js';

const P = 'urn:oasis:names:tc:SAML:2.0:protocol';
const A = 'urn:oasis:names:tc:SAML:2.0:assertion';

const root = (xml: string) => parseStrictXml(xml).documentElement;

/** What the sender is told of a refusal (the reason is only logged). */
const publicOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    return (err as SamlRequestError).publicMessage;
  }
  return undefined;
};

describe('SAML logout messages', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const other = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const key = createPublicKey(publicKey);
  const messages = { unsigned: 'not signed', failed: 'bad signature' };

  const request = () =>
    buildLogoutRequest({
      id: '_req1',
      issueInstant: new Date('2026-12-01T10:00:00Z'),
      issuer: 'https://idp.example.test/realms/r',
      destination: 'https://sp.example.test/slo',
      nameId: 'jane@example.test',
      nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      sessionIndex: '_s1',
    });

  describe('LogoutRequest', () => {
    it('builds what it reads', () => {
      expect(readLogoutRequest(root(request()))).toEqual({
        id: '_req1',
        issuer: 'https://idp.example.test/realms/r',
        issueInstant: '2026-12-01T10:00:00.000Z',
        destination: 'https://sp.example.test/slo',
        nameId: 'jane@example.test',
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        sessionIndexes: ['_s1'],
        notOnOrAfter: null,
      });
    });

    it('escapes what it carries', () => {
      const xml = buildLogoutRequest({
        id: '_r',
        issueInstant: new Date(),
        issuer: 'i',
        destination: 'https://sp.example.test/slo?a=1&b="2"',
        nameId: '<x>&',
        nameIdFormat: 'f',
        sessionIndex: 's',
      });
      const read = readLogoutRequest(root(xml));
      expect(read.nameId).toBe('<x>&');
      expect(read.destination).toBe('https://sp.example.test/slo?a=1&b="2"');
    });

    it.each([
      [
        'another root',
        `<samlp:AuthnRequest xmlns:samlp="${P}" ID="_a" Version="2.0"/>`,
        'not a samlp:LogoutRequest',
      ],
      [
        'no Version 2.0',
        `<samlp:LogoutRequest xmlns:samlp="${P}" xmlns:saml="${A}" ID="_a"><saml:Issuer>i</saml:Issuer><saml:NameID>n</saml:NameID></samlp:LogoutRequest>`,
        'not SAML 2.0',
      ],
      [
        'no ID',
        `<samlp:LogoutRequest xmlns:samlp="${P}" xmlns:saml="${A}" Version="2.0"><saml:Issuer>i</saml:Issuer><saml:NameID>n</saml:NameID></samlp:LogoutRequest>`,
        'no valid ID',
      ],
      [
        'no Issuer',
        `<samlp:LogoutRequest xmlns:samlp="${P}" xmlns:saml="${A}" ID="_a" Version="2.0"><saml:NameID>n</saml:NameID></samlp:LogoutRequest>`,
        'no Issuer',
      ],
      [
        'no NameID',
        `<samlp:LogoutRequest xmlns:samlp="${P}" xmlns:saml="${A}" ID="_a" Version="2.0"><saml:Issuer>i</saml:Issuer></samlp:LogoutRequest>`,
        'no NameID',
      ],
      [
        'an EncryptedID',
        `<samlp:LogoutRequest xmlns:samlp="${P}" xmlns:saml="${A}" ID="_a" Version="2.0"><saml:Issuer>i</saml:Issuer><saml:EncryptedID/></samlp:LogoutRequest>`,
        'unexpected element',
      ],
      [
        'two NameIDs',
        `<samlp:LogoutRequest xmlns:samlp="${P}" xmlns:saml="${A}" ID="_a" Version="2.0"><saml:Issuer>i</saml:Issuer><saml:NameID>n</saml:NameID><saml:NameID>m</saml:NameID></samlp:LogoutRequest>`,
        'repeated or out of order',
      ],
      [
        'NameID before Issuer',
        `<samlp:LogoutRequest xmlns:samlp="${P}" xmlns:saml="${A}" ID="_a" Version="2.0"><saml:NameID>n</saml:NameID><saml:Issuer>i</saml:Issuer></samlp:LogoutRequest>`,
        'repeated or out of order',
      ],
    ])('refuses %s', (_what, xml, reason) => {
      expect(() => readLogoutRequest(root(xml))).toThrow(SamlRequestError);
      expect(() => readLogoutRequest(root(xml))).toThrow(reason);
    });
  });

  describe('LogoutResponse', () => {
    it('builds what it reads, with a second-level status', () => {
      const xml = buildLogoutResponse({
        id: '_resp1',
        issueInstant: new Date('2026-12-01T10:00:00Z'),
        issuer: 'https://idp.example.test/realms/r',
        destination: 'https://sp.example.test/slo',
        inResponseTo: '_req1',
        statusCode: STATUS_SUCCESS,
        subStatusCode: STATUS_PARTIAL_LOGOUT,
      });
      expect(readLogoutResponse(root(xml))).toEqual({
        id: '_resp1',
        issuer: 'https://idp.example.test/realms/r',
        issueInstant: '2026-12-01T10:00:00.000Z',
        destination: 'https://sp.example.test/slo',
        inResponseTo: '_req1',
        statusCode: STATUS_SUCCESS,
        subStatusCode: STATUS_PARTIAL_LOGOUT,
      });
    });

    it('refuses one without a Status', () => {
      const xml = `<samlp:LogoutResponse xmlns:samlp="${P}" xmlns:saml="${A}" ID="_a" Version="2.0"><saml:Issuer>i</saml:Issuer></samlp:LogoutResponse>`;
      expect(() => readLogoutResponse(root(xml))).toThrow('no Status');
    });
  });

  describe('HTTP-POST binding: enveloped signature', () => {
    it('verifies, the signature right after the Issuer, with RSA-SHA512 too', () => {
      for (const alg of ['rsa-sha256', 'rsa-sha512'] as const) {
        const signed = signEnveloped(request(), '_req1', privateKey, alg);
        expect(signed).toMatch(/<\/saml:Issuer><Signature /);
        const verified = verifySignedRoot(signed, root(signed), key, messages);
        expect(readLogoutRequest(verified).nameId).toBe('jane@example.test');
      }
    });

    it('refuses a signature by another key', () => {
      const signed = signEnveloped(request(), '_req1', other.privateKey);
      expect(
        publicOf(() => verifySignedRoot(signed, root(signed), key, messages)),
      ).toBe('bad signature');
    });

    it('refuses a message altered after signing', () => {
      const signed = signEnveloped(request(), '_req1', privateKey).replace(
        'jane@example.test',
        'admin@example.test',
      );
      expect(
        publicOf(() => verifySignedRoot(signed, root(signed), key, messages)),
      ).toBe('bad signature');
    });

    it('refuses an unsigned message', () => {
      expect(
        publicOf(() =>
          verifySignedRoot(request(), root(request()), key, messages),
        ),
      ).toBe('not signed');
    });
  });

  describe('HTTP-Redirect binding: query-string signature', () => {
    const query = (url: string) => parseRedirectQuery(url.split('?')[1]);

    it('deflates the message and signs the query string', () => {
      const url = redirectBindingUrl({
        url: 'https://sp.example.test/slo?x=1',
        parameter: 'SAMLRequest',
        xml: request(),
        relayState: 'abc',
        privateKeyPem: privateKey,
        algorithm: 'rsa-sha512',
      });
      expect(
        url.startsWith('https://sp.example.test/slo?x=1&SAMLRequest='),
      ).toBe(true);
      const q = parseRedirectQuery(url.split('?')[1]);
      expect(q.relayState).toBe('abc');
      expect(q.sigAlg).toBe(
        'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
      );
      expect(
        inflateRawSync(Buffer.from(q.samlRequest!, 'base64')).toString(),
      ).toBe(request());
      expect(() => verifyRedirectSignature(q, key, messages)).not.toThrow();
    });

    it('signs a SAMLResponse the same way, and a tampered RelayState fails', () => {
      const url = redirectBindingUrl({
        url: 'https://sp.example.test/slo',
        parameter: 'SAMLResponse',
        xml: '<x/>',
        relayState: 'abc',
        privateKeyPem: privateKey,
      });
      expect(() =>
        verifyRedirectSignature(query(url), key, messages),
      ).not.toThrow();
      const tampered = url.replace('RelayState=abc', 'RelayState=abd');
      expect(
        publicOf(() => verifyRedirectSignature(query(tampered), key, messages)),
      ).toBe('bad signature');
    });

    it('refuses a query with both SAMLRequest and SAMLResponse', () => {
      const url = redirectBindingUrl({
        url: 'https://sp.example.test/slo',
        parameter: 'SAMLResponse',
        xml: '<x/>',
        relayState: null,
        privateKeyPem: privateKey,
      });
      expect(
        publicOf(() =>
          verifyRedirectSignature(
            query(`${url}&SAMLRequest=eA`),
            key,
            messages,
          ),
        ),
      ).toBe('bad signature');
    });

    it('refuses an unsigned query', () => {
      const url = redirectBindingUrl({
        url: 'https://sp.example.test/slo',
        parameter: 'SAMLRequest',
        xml: request(),
        relayState: null,
        privateKeyPem: null,
      });
      expect(url).not.toContain('Signature=');
      expect(
        publicOf(() => verifyRedirectSignature(query(url), key, messages)),
      ).toBe('not signed');
    });
  });

  describe('HTTP-POST binding page', () => {
    it('posts the message with its RelayState, escaped, under a strict CSP', () => {
      const html = postBindingPage({
        url: 'https://sp.example.test/slo?a=1&b=2',
        parameter: 'SAMLResponse',
        xml: '<x/>',
        relayState: '"><script>',
        nonce: 'n0nce',
        title: 'Signing out…',
        noscript: 'Continue.',
      });
      expect(html).toContain(
        'action="https://sp.example.test/slo?a=1&amp;b=2"',
      );
      expect(html).toContain(
        `name="SAMLResponse" value="${Buffer.from('<x/>').toString('base64')}"`,
      );
      expect(html).toContain('value="&quot;&gt;&lt;script&gt;"');
      expect(html).toContain('<script nonce="n0nce">');
      expect(postBindingCsp('https://sp.example.test/slo', 'n0nce')).toBe(
        "default-src 'none'; script-src 'nonce-n0nce'; form-action https://sp.example.test; base-uri 'none'; frame-ancestors 'none'",
      );
    });
  });
});
