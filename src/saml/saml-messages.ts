/**
 * The SAML messages the IdP sends besides the Response (LogoutRequest and
 * LogoutResponse), the strict readers of the ones it receives, and the
 * bindings they travel over (HTTP-Redirect and HTTP-POST, SAML bindings
 * §3.4 and §3.5).
 *
 * Readers take an element from `parseStrictXml` (no DTD, comment, CDATA,
 * duplicate ID...) and check the schema shape: each child in order, at most
 * as often as the schema allows, nothing unknown. Whoever acts on a signed
 * message reads it from the bytes the signature covers (`verifySignedRoot`).
 */
import { randomBytes, sign as cryptoSign } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { SignedXml } from 'xml-crypto';
import {
  MAX_REQUEST_ID_LENGTH,
  NCNAME,
  SAML_ASSERTION_NS,
  SAML_PROTOCOL_NS,
  SamlRequestError,
  XMLDSIG_NS,
  attr,
  childElements,
  is,
  q,
  textOf,
} from './saml-request-verifier.js';

export const BINDING_REDIRECT =
  'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
export const BINDING_POST = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';

export const STATUS_SUCCESS = 'urn:oasis:names:tc:SAML:2.0:status:Success';
export const STATUS_REQUESTER = 'urn:oasis:names:tc:SAML:2.0:status:Requester';
export const STATUS_RESPONDER = 'urn:oasis:names:tc:SAML:2.0:status:Responder';
export const STATUS_PARTIAL_LOGOUT =
  'urn:oasis:names:tc:SAML:2.0:status:PartialLogout';
export const STATUS_UNKNOWN_PRINCIPAL =
  'urn:oasis:names:tc:SAML:2.0:status:UnknownPrincipal';

const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

/** The XML signature algorithms the IdP signs with, per service provider. */
export const SIGNING_ALGORITHMS = {
  'rsa-sha256': {
    uri: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    digestUri: 'http://www.w3.org/2001/04/xmlenc#sha256',
    hash: 'sha256',
  },
  'rsa-sha512': {
    uri: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
    digestUri: 'http://www.w3.org/2001/04/xmlenc#sha512',
    hash: 'sha512',
  },
} as const;

export type SigningAlgorithm = keyof typeof SIGNING_ALGORITHMS;

export const SIGNING_ALGORITHM_NAMES = Object.keys(
  SIGNING_ALGORITHMS,
) as SigningAlgorithm[];

export type SloBinding = 'redirect' | 'post';

export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A new message ID: an NCName (must not start with a digit). */
export function newMessageId(): string {
  return `_${randomBytes(20).toString('hex')}`;
}

// ─── SIGNING ────────────────────────────────────────────

/**
 * An enveloped signature of the element whose ID is `id`, placed right
 * after that element's Issuer, where the SAML schema puts it. Every message
 * the IdP signs (Response, Assertion, LogoutRequest, LogoutResponse) starts
 * with its Issuer.
 */
export function signEnveloped(
  xml: string,
  id: string,
  privateKeyPem: string,
  algorithm: SigningAlgorithm = 'rsa-sha256',
  certificatePem?: string,
): string {
  const alg = SIGNING_ALGORITHMS[algorithm];
  const sig = new SignedXml({
    privateKey: privateKeyPem,
    publicCert: certificatePem,
    getKeyInfoContent: certificatePem ? SignedXml.getKeyInfoContent : undefined,
    signatureAlgorithm: alg.uri,
    canonicalizationAlgorithm: EXC_C14N,
  });
  const element = `//*[@ID='${id}']`;
  sig.addReference({
    xpath: element,
    digestAlgorithm: alg.digestUri,
    transforms: [ENVELOPED, EXC_C14N],
  });
  sig.computeSignature(xml, {
    location: {
      reference: `${element}/*[local-name(.)='Issuer' and namespace-uri(.)='${SAML_ASSERTION_NS}']`,
      action: 'after',
    },
  });
  return sig.getSignedXml();
}

// ─── LOGOUT MESSAGES ────────────────────────────────────

/** A LogoutRequest, as read from its (signed) element. */
export interface SamlLogoutRequest {
  id: string;
  issuer: string;
  issueInstant: string | null;
  destination: string | null;
  nameId: string;
  nameIdFormat: string | null;
  sessionIndexes: string[];
  notOnOrAfter: string | null;
}

/** A LogoutResponse, as read from its (signed) element. */
export interface SamlLogoutResponse {
  id: string;
  issuer: string;
  issueInstant: string | null;
  destination: string | null;
  inResponseTo: string | null;
  statusCode: string;
  subStatusCode: string | null;
}

const LOGOUT_REQUEST_CHILDREN: ReadonlyArray<
  readonly [string, string, number]
> = [
  // [namespace, name, maximum count]; schema order.
  [SAML_ASSERTION_NS, 'Issuer', 1],
  [XMLDSIG_NS, 'Signature', 1],
  [SAML_PROTOCOL_NS, 'Extensions', 1],
  [SAML_ASSERTION_NS, 'NameID', 1],
  [SAML_PROTOCOL_NS, 'SessionIndex', 50],
];

const LOGOUT_RESPONSE_CHILDREN: ReadonlyArray<
  readonly [string, string, number]
> = [
  [SAML_ASSERTION_NS, 'Issuer', 1],
  [XMLDSIG_NS, 'Signature', 1],
  [SAML_PROTOCOL_NS, 'Extensions', 1],
  [SAML_PROTOCOL_NS, 'Status', 1],
];

/** The children of `root` checked against a schema order; by local name. */
function readOrdered(
  root: Element,
  spec: ReadonlyArray<readonly [string, string, number]>,
  what: string,
): Map<string, Element[]> {
  const found = new Map<string, Element[]>();
  let last = -1;
  for (const child of childElements(root)) {
    const index = spec.findIndex(([ns, name]) => is(child, ns, name));
    if (index < 0) {
      throw new SamlRequestError(
        `unexpected element ${q(`{${child.namespaceURI ?? ''}}${child.localName}`)} in ${what}`,
        `Invalid ${what}`,
      );
    }
    const list = found.get(spec[index][1]) ?? [];
    if (index < last || list.length >= spec[index][2]) {
      throw new SamlRequestError(
        `${q(child.localName)} is repeated or out of order in ${what}`,
        `Invalid ${what}`,
      );
    }
    last = index;
    list.push(child);
    found.set(spec[index][1], list);
  }
  return found;
}

function messageId(root: Element, what: string): string {
  const id = attr(root, 'ID') ?? '';
  if (!id || id.length > MAX_REQUEST_ID_LENGTH || !NCNAME.test(id)) {
    throw new SamlRequestError(`${what} has no valid ID`, `${what} missing ID`);
  }
  return id;
}

function checkVersion(root: Element, what: string): void {
  if (attr(root, 'Version') !== '2.0') {
    throw new SamlRequestError(`${what} is not SAML 2.0`, `Invalid ${what}`);
  }
}

function issuerOf(found: Map<string, Element[]>, what: string): string {
  const el = found.get('Issuer')?.[0];
  const issuer = el ? textOf(el, 'Issuer') : '';
  if (!issuer) {
    throw new SamlRequestError(
      `${what} has no Issuer`,
      `${what} missing Issuer`,
    );
  }
  return issuer;
}

/** Reads a LogoutRequest (SAML core §3.7.1) from its root element. */
export function readLogoutRequest(root: Element): SamlLogoutRequest {
  if (!is(root, SAML_PROTOCOL_NS, 'LogoutRequest')) {
    throw new SamlRequestError(
      'the root element is not a samlp:LogoutRequest',
      'Invalid LogoutRequest',
    );
  }
  checkVersion(root, 'LogoutRequest');
  const id = messageId(root, 'LogoutRequest');
  const found = readOrdered(root, LOGOUT_REQUEST_CHILDREN, 'LogoutRequest');
  const issuer = issuerOf(found, 'LogoutRequest');
  const nameIdEl = found.get('NameID')?.[0];
  if (!nameIdEl) {
    // A BaseID or an EncryptedID is refused with the unknown elements.
    throw new SamlRequestError(
      'the LogoutRequest has no NameID',
      'LogoutRequest missing NameID',
    );
  }
  const nameId = textOf(nameIdEl, 'NameID');
  if (!nameId || nameId.length > 1024) {
    throw new SamlRequestError(
      'the LogoutRequest NameID is empty or too long',
      'Invalid LogoutRequest',
    );
  }
  return {
    id,
    issuer,
    issueInstant: attr(root, 'IssueInstant'),
    destination: attr(root, 'Destination'),
    nameId,
    nameIdFormat: attr(nameIdEl, 'Format'),
    sessionIndexes: (found.get('SessionIndex') ?? []).map((el) =>
      textOf(el, 'SessionIndex'),
    ),
    notOnOrAfter: attr(root, 'NotOnOrAfter'),
  };
}

/** Reads a LogoutResponse (SAML core §3.7.2) from its root element. */
export function readLogoutResponse(root: Element): SamlLogoutResponse {
  if (!is(root, SAML_PROTOCOL_NS, 'LogoutResponse')) {
    throw new SamlRequestError(
      'the root element is not a samlp:LogoutResponse',
      'Invalid LogoutResponse',
    );
  }
  checkVersion(root, 'LogoutResponse');
  const id = messageId(root, 'LogoutResponse');
  const found = readOrdered(root, LOGOUT_RESPONSE_CHILDREN, 'LogoutResponse');
  const issuer = issuerOf(found, 'LogoutResponse');
  const status = found.get('Status')?.[0];
  if (!status) {
    throw new SamlRequestError(
      'the LogoutResponse has no Status',
      'Invalid LogoutResponse',
    );
  }
  const codeEl = childElements(status).find((c) =>
    is(c, SAML_PROTOCOL_NS, 'StatusCode'),
  );
  const subEl = codeEl
    ? childElements(codeEl).find((c) => is(c, SAML_PROTOCOL_NS, 'StatusCode'))
    : undefined;
  return {
    id,
    issuer,
    issueInstant: attr(root, 'IssueInstant'),
    destination: attr(root, 'Destination'),
    inResponseTo: attr(root, 'InResponseTo'),
    statusCode: (codeEl && attr(codeEl, 'Value')) || '',
    subStatusCode: subEl ? attr(subEl, 'Value') : null,
  };
}

/**
 * A LogoutRequest, unsigned: from the IdP to a session participant, or
 * from the broker (as SP) to an upstream IdP. The NameID is written as the
 * assertion carried it: Format and qualifiers only when it had them.
 */
export function buildLogoutRequest(input: {
  id: string;
  issueInstant: Date;
  issuer: string;
  destination: string;
  nameId: string;
  nameIdFormat: string | null;
  nameQualifier?: string | null;
  spNameQualifier?: string | null;
  sessionIndex: string | null;
}): string {
  const nameIdAttrs =
    (input.nameQualifier
      ? ` NameQualifier="${escapeXml(input.nameQualifier)}"`
      : '') +
    (input.spNameQualifier
      ? ` SPNameQualifier="${escapeXml(input.spNameQualifier)}"`
      : '') +
    (input.nameIdFormat ? ` Format="${escapeXml(input.nameIdFormat)}"` : '');
  return (
    `<samlp:LogoutRequest xmlns:samlp="${SAML_PROTOCOL_NS}" xmlns:saml="${SAML_ASSERTION_NS}"` +
    ` ID="${escapeXml(input.id)}" Version="2.0" IssueInstant="${input.issueInstant.toISOString()}"` +
    ` Destination="${escapeXml(input.destination)}">` +
    `<saml:Issuer>${escapeXml(input.issuer)}</saml:Issuer>` +
    `<saml:NameID${nameIdAttrs}>${escapeXml(input.nameId)}</saml:NameID>` +
    (input.sessionIndex
      ? `<samlp:SessionIndex>${escapeXml(input.sessionIndex)}</samlp:SessionIndex>`
      : '') +
    `</samlp:LogoutRequest>`
  );
}

/** A LogoutResponse, unsigned. */
export function buildLogoutResponse(input: {
  id: string;
  issueInstant: Date;
  issuer: string;
  destination: string;
  inResponseTo: string;
  statusCode: string;
  subStatusCode?: string | null;
}): string {
  const sub = input.subStatusCode
    ? `<samlp:StatusCode Value="${escapeXml(input.subStatusCode)}"/>`
    : '';
  return (
    `<samlp:LogoutResponse xmlns:samlp="${SAML_PROTOCOL_NS}" xmlns:saml="${SAML_ASSERTION_NS}"` +
    ` ID="${escapeXml(input.id)}" Version="2.0" IssueInstant="${input.issueInstant.toISOString()}"` +
    ` Destination="${escapeXml(input.destination)}" InResponseTo="${escapeXml(input.inResponseTo)}">` +
    `<saml:Issuer>${escapeXml(input.issuer)}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="${escapeXml(input.statusCode)}">${sub}</samlp:StatusCode></samlp:Status>` +
    `</samlp:LogoutResponse>`
  );
}

// ─── BINDINGS ───────────────────────────────────────────

export type SamlParameter = 'SAMLRequest' | 'SAMLResponse';

/**
 * The HTTP-Redirect binding URL (SAML bindings §3.4.4): the message
 * DEFLATEd and base64-encoded, and, with a key, the signature over the
 * encoded parameter, `RelayState` and `SigAlg` exactly as they appear in
 * the URL. The XML itself carries no signature in this binding.
 */
export function redirectBindingUrl(input: {
  url: string;
  parameter: SamlParameter;
  xml: string;
  relayState: string | null;
  privateKeyPem: string | null;
  algorithm?: SigningAlgorithm;
}): string {
  const encoded = deflateRawSync(Buffer.from(input.xml, 'utf-8')).toString(
    'base64',
  );
  let query = `${input.parameter}=${encodeURIComponent(encoded)}`;
  if (input.relayState) {
    query += `&RelayState=${encodeURIComponent(input.relayState)}`;
  }
  if (input.privateKeyPem) {
    const alg = SIGNING_ALGORITHMS[input.algorithm ?? 'rsa-sha256'];
    query += `&SigAlg=${encodeURIComponent(alg.uri)}`;
    const signature = cryptoSign(
      alg.hash,
      Buffer.from(query, 'utf-8'),
      input.privateKeyPem,
    ).toString('base64');
    query += `&Signature=${encodeURIComponent(signature)}`;
  }
  return `${input.url}${input.url.includes('?') ? '&' : '?'}${query}`;
}

/**
 * The HTTP-POST binding page: a form posting the message, submitted by a
 * nonce'd script (the page's CSP allows only that script and that form
 * target), with a button when scripts are off.
 */
export function postBindingPage(input: {
  url: string;
  parameter: SamlParameter;
  xml: string;
  relayState: string | null;
  nonce: string;
  title: string;
  noscript: string;
}): string {
  const encoded = Buffer.from(input.xml, 'utf-8').toString('base64');
  const relay = input.relayState
    ? `\n    <input type="hidden" name="RelayState" value="${escapeHtml(input.relayState)}">`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title></head>
<body>
  <form id="saml" method="POST" action="${escapeHtml(input.url)}">
    <input type="hidden" name="${input.parameter}" value="${escapeHtml(encoded)}">${relay}
    <noscript><p>${escapeHtml(input.noscript)}</p><button type="submit">Continue</button></noscript>
  </form>
  <script nonce="${escapeHtml(input.nonce)}">document.getElementById('saml').submit();</script>
</body>
</html>`;
}

/** The CSP of a POST-binding page: its script, its form target. */
export function postBindingCsp(url: string, nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `form-action ${new URL(url).origin}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}
