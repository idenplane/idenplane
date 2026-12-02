/**
 * Reads a service provider's SAML metadata (an SPSSODescriptor) into the
 * settings of a SAML service provider, for an admin to review and save.
 *
 * As for IdP metadata (parseIdpMetadata): no DTD or entity is accepted (no
 * XXE), and every parser warning is fatal, so xmldom never recovers into a
 * partial document. Comments are allowed (Shibboleth's generated metadata
 * has them): nothing here is signed or checked against a signature. The
 * metadata's own signature is not checked either: the admin vouches for
 * what they paste, and a URL is fetched over the SSRF-safe client.
 */
import { X509Certificate } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import {
  BINDING_POST,
  BINDING_REDIRECT,
  type SloBinding,
} from './saml-messages.js';

const MD_NS = 'urn:oasis:names:tc:SAML:2.0:metadata';
const DS_NS = 'http://www.w3.org/2000/09/xmldsig#';

/** Largest metadata document read. */
export const MAX_SP_METADATA_SIZE = 1024 * 1024;

/** The NameID formats the IdP issues, in the order one is picked. */
const NAMEID_PREFERENCE = [
  'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
  'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
];

export class SpMetadataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpMetadataError';
  }
}

/** The service provider settings a metadata document fills. */
export interface SpMetadataFields {
  entityId: string;
  /** The default HTTP-POST AssertionConsumerService. */
  acsUrl: string;
  /** The other HTTP-POST AssertionConsumerService locations. */
  validRedirectUris: string[];
  sloUrl: string | null;
  sloBinding: SloBinding;
  /** The SP's signing certificate (PEM), when it publishes one. */
  certificate: string | null;
  nameIdFormat: string;
  /** WantAssertionsSigned="true". */
  signAssertions?: boolean;
}

export interface SpMetadataImport {
  fields: SpMetadataFields;
  /** What the metadata has that the IdP does not use, for the admin. */
  warnings: string[];
}

function direct(parent: Element, name: string): Element[] {
  return Array.from(parent.childNodes).filter(
    (n): n is Element =>
      n.nodeType === 1 &&
      (n as Element).namespaceURI === MD_NS &&
      (n as Element).localName === name,
  );
}

/** An https URL (http on loopback only, for local testing). */
function isEndpointUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash) return false;
  const loopback =
    url.hostname === 'localhost' ||
    url.hostname.endsWith('.localhost') ||
    url.hostname === '[::1]' ||
    /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopback);
}

function location(el: Element, what: string): string {
  const value = (el.getAttribute('Location') ?? '').trim();
  if (!value || value.length > 2048 || !isEndpointUrl(value)) {
    throw new SpMetadataError(
      `The metadata's ${what} location ${JSON.stringify(value.slice(0, 200))} is not an https URL.`,
    );
  }
  return value;
}

/** A certificate's base64 body as PEM, if it reads as an X.509 certificate. */
function certificatePem(body: string): string | null {
  const compact = body.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null;
  const pem = `-----BEGIN CERTIFICATE-----\n${(
    compact.match(/.{1,64}/g) ?? []
  ).join('\n')}\n-----END CERTIFICATE-----\n`;
  try {
    new X509Certificate(pem);
  } catch {
    return null;
  }
  return pem;
}

/**
 * Reads the SP settings from SAML metadata: an EntityDescriptor, or an
 * EntitiesDescriptor holding exactly one SPSSODescriptor.
 */
export function parseSpMetadata(xml: string): SpMetadataImport {
  if (xml.length > MAX_SP_METADATA_SIZE) {
    throw new SpMetadataError('The metadata is too large.');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new SpMetadataError('Metadata with a DTD is not accepted.');
  }
  const fail = (msg: unknown): never => {
    throw new SpMetadataError(
      `The metadata is not well-formed XML: ${String(msg).slice(0, 200)}`,
    );
  };
  let doc: Document;
  try {
    const parser = new DOMParser({
      onError: (_level, message) => fail(message),
    });
    // xmldom's Document type lacks the HTML members of the DOM library's
    // Document. Only DOM Core members are read, and xmldom implements them.
    // A byte order mark (as a UTF-8 file starts with) is not XML.
    const text = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
    doc = parser.parseFromString(text, 'text/xml') as unknown as Document;
  } catch (err) {
    if (err instanceof SpMetadataError) throw err;
    throw new SpMetadataError('The metadata is not well-formed XML.');
  }
  const sps = Array.from(doc.getElementsByTagNameNS(MD_NS, 'SPSSODescriptor'));
  if (sps.length !== 1) {
    throw new SpMetadataError(
      sps.length === 0
        ? 'The metadata describes no SAML service provider (no SPSSODescriptor).'
        : 'The metadata describes more than one service provider; paste the one to add.',
    );
  }
  const sp = sps[0];
  const entity = sp.parentNode as Element | null;
  const entityId =
    entity?.namespaceURI === MD_NS && entity.localName === 'EntityDescriptor'
      ? (entity.getAttribute('entityID') ?? '').trim()
      : '';
  if (!entityId) throw new SpMetadataError('The metadata has no entityID.');
  if (entityId.length > 2048) {
    throw new SpMetadataError('The metadata entityID is too long.');
  }
  const warnings: string[] = [];

  // AssertionConsumerService: the IdP answers over HTTP-POST only.
  const acs = direct(sp, 'AssertionConsumerService');
  const post = acs
    .filter((a) => a.getAttribute('Binding') === BINDING_POST)
    .sort((a, b) => {
      const def = (e: Element) =>
        e.getAttribute('isDefault') === 'true' ? 0 : 1;
      const idx = (e: Element) => Number(e.getAttribute('index') ?? '0') || 0;
      return def(a) - def(b) || idx(a) - idx(b);
    });
  if (post.length === 0) {
    throw new SpMetadataError(
      'The metadata has no AssertionConsumerService with the HTTP-POST binding, the only one Idenplane answers with.',
    );
  }
  const acsUrls = post.map((a) => location(a, 'AssertionConsumerService'));
  const others = acs.length - post.length;
  if (others > 0) {
    warnings.push(
      `${others} AssertionConsumerService endpoint(s) with another binding than HTTP-POST were left out.`,
    );
  }

  // SingleLogoutService: HTTP-Redirect preferred, then HTTP-POST.
  const slo = direct(sp, 'SingleLogoutService');
  const sloRedirect = slo.find(
    (s) => s.getAttribute('Binding') === BINDING_REDIRECT,
  );
  const sloPost = slo.find((s) => s.getAttribute('Binding') === BINDING_POST);
  const sloChosen = sloRedirect ?? sloPost;
  if (slo.length > 0 && !sloChosen) {
    warnings.push(
      'The SingleLogoutService uses neither HTTP-Redirect nor HTTP-POST; Single Logout is left off.',
    );
  }

  // Certificates: the first signing one (or one with no `use`).
  const signing: string[] = [];
  let encryption = false;
  for (const kd of direct(sp, 'KeyDescriptor')) {
    const use = kd.getAttribute('use');
    if (use === 'encryption') {
      encryption = true;
      continue;
    }
    for (const c of Array.from(
      kd.getElementsByTagNameNS(DS_NS, 'X509Certificate'),
    )) {
      const pem = certificatePem(c.textContent ?? '');
      if (!pem) {
        throw new SpMetadataError(
          'A signing certificate in the metadata cannot be read as an X.509 certificate.',
        );
      }
      if (!signing.includes(pem)) signing.push(pem);
    }
  }
  if (signing.length > 1) {
    warnings.push(
      `The metadata lists ${signing.length} signing certificates; the first is used to verify the service provider's requests.`,
    );
  }
  if (encryption) {
    warnings.push(
      'The metadata has an encryption certificate: Idenplane does not encrypt assertions for service providers, so it is not used.',
    );
  }
  if (sp.getAttribute('AuthnRequestsSigned') === 'true' && !signing.length) {
    warnings.push(
      'The metadata says the service provider signs its requests but has no signing certificate: its requests are accepted unsigned until one is added.',
    );
  }

  const formats = direct(sp, 'NameIDFormat').map((f) =>
    (f.textContent ?? '').trim(),
  );
  const nameIdFormat =
    NAMEID_PREFERENCE.find((f) => formats.includes(f)) ??
    'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified';
  if (formats.length > 0 && !formats.includes(nameIdFormat)) {
    warnings.push(
      `None of the metadata's NameID formats (${formats.join(', ')}) is one Idenplane issues; the unspecified format (the username) is used.`,
    );
  }

  const fields: SpMetadataFields = {
    entityId,
    acsUrl: acsUrls[0],
    validRedirectUris: [...new Set(acsUrls.slice(1))].filter(
      (u) => u !== acsUrls[0],
    ),
    sloUrl: sloChosen ? location(sloChosen, 'SingleLogoutService') : null,
    sloBinding: sloChosen === sloPost && sloPost ? 'post' : 'redirect',
    certificate: signing[0] ?? null,
    nameIdFormat,
  };
  if (sp.getAttribute('WantAssertionsSigned') === 'true') {
    fields.signAssertions = true;
  }
  return { fields, warnings };
}
