import { samlIdpCertificate } from './saml-idp-certificate.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import {
  Injectable,
  BadRequestException,
  ConflictException,
  Logger,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import { inflate, inflateRaw } from 'zlib';
import { promisify } from 'util';
import type { Prisma, Realm, SamlServiceProvider, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { CreateSamlSpDto } from './dto/create-saml-sp.dto.js';
import { UpdateSamlSpDto } from './dto/update-saml-sp.dto.js';
import { LeaderService } from '../cache/leader.service.js';
import { samlSsoEndpoint } from './saml-metadata.service.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { loadUserGrants, type UserGrants } from '../auth/user-grants.js';
import {
  NAME_FORMATS,
  USER_FIELDS,
  checkAttributeStatements,
  customAttributeNames,
  isUserField,
  readAttributeStatements,
  type NameFormat,
  type SamlAttributeStatements,
} from './saml-attribute-statements.js';
import {
  signEnveloped,
  STATUS_RESPONDER,
  type SigningAlgorithm,
} from './saml-messages.js';
import {
  MAX_SP_METADATA_SIZE,
  SpMetadataError,
  parseSpMetadata,
  type SpMetadataImport,
} from './saml-sp-metadata.js';
import {
  isSamlEndpointUrl,
  NAMEID_FORMATS,
} from '../identity-providers/saml-config.js';
import {
  ResponseTooLargeError,
  SsrfBlockedError,
  safeGet,
} from '../common/security/safe-http-client.js';
import {
  SamlRequestError,
  assertNoXmlSignature,
  q,
  parseAuthnRequest,
  parseStrictXml,
  spVerificationKey,
  verifyEnvelopedSignature,
  verifyRedirectSignature,
  type ParsedSamlRequest,
  type RedirectQuery,
  type SamlAuthnRequest,
} from './saml-request-verifier.js';

const nameIdResolvers = new Map<string, (user: User) => string>([
  [NAMEID_FORMATS.unspecified, (user) => user.username],
  [NAMEID_FORMATS.emailAddress, (user) => user.email ?? user.username],
  [NAMEID_FORMATS.persistent, (user) => user.id],
  [NAMEID_FORMATS.transient, () => `_${randomUUID()}`],
]);

export function supportsSamlNameIdFormat(format: string): boolean {
  return nameIdResolvers.has(format);
}

const inflateAsync = promisify(inflate);

/** A stored algorithm name, `rsa-sha256` for anything unknown. */
export function signingAlgorithmName(
  name: string | null | undefined,
): SigningAlgorithm {
  return name === 'rsa-sha512' ? 'rsa-sha512' : 'rsa-sha256';
}
const inflateRawAsync = promisify(inflateRaw);

export const MAX_XML_SIZE = 256 * 1024; // 256 KB max to prevent XML bomb

/**
 * Decodes a SAMLRequest: inflated when it is compressed, as is otherwise.
 * The HTTP-Redirect binding compresses with raw DEFLATE (RFC 1951, SAML
 * bindings §3.4.4.1); a zlib-wrapped stream is accepted too. Inflation stops
 * at MAX_XML_SIZE, so a small compressed request cannot expand into a huge
 * buffer before the size check (a decompression bomb, ASVS 5.0 V5.2.3).
 */
export async function decodeSamlRequest(samlRequest: string): Promise<string> {
  const decoded = Buffer.from(samlRequest, 'base64');
  for (const inflateFn of [inflateRawAsync, inflateAsync]) {
    try {
      const inflated = await inflateFn(decoded, {
        maxOutputLength: MAX_XML_SIZE + 1,
      });
      return inflated.toString('utf-8');
    } catch (err) {
      if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
        throw new BadRequestException(
          'SAMLRequest exceeds maximum allowed size',
        );
      }
    }
  }
  return decoded.toString('utf-8');
}

/** How far apart the SP's clock and ours may be (seconds). */
const DEFAULT_CLOCK_SKEW_SECONDS = 180;
/** How old an AuthnRequest may be when it arrives (seconds). */
const DEFAULT_REQUEST_MAX_AGE_SECONDS = 300;

/** xs:dateTime as SAML uses it (UTC, `Z`; an offset or none tolerated). */
const XS_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

function secondsFromEnv(name: string, fallback: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : fallback;
}

/** The SAMLRequest as it arrived, per binding. */
export type SamlInboundRequest =
  | { binding: 'redirect'; query: RedirectQuery }
  | { binding: 'post'; samlRequest?: string; relayState?: string };

/** What the IdP-side time and replay checks read of a request. */
export type TimedRequest = Pick<SamlAuthnRequest, 'id' | 'issueInstant'>;

/** A SAML Response the IdP issued, and what Single Logout needs of it. */
export interface IssuedSamlResponse {
  /** Base64, as the HTTP-POST binding sends it. */
  samlResponse: string;
  nameId: string;
  nameIdFormat: string;
  sessionIndex: string;
}

/** An AuthnRequest that passed every check but the ACS URL and replay ones. */
export interface AcceptedAuthnRequest {
  sp: SamlServiceProvider;
  request: SamlAuthnRequest;
  relayState: string;
  /** Whether the request was signed and its signature verified. */
  signed: boolean;
}

@Injectable()
export class SamlIdpService {
  private readonly logger = new Logger(SamlIdpService.name);

  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly leader: LeaderService,
    @Optional() private readonly customAttributes?: CustomAttributesService,
  ) {}

  // ─── AUTHN REQUEST VALIDATION ──────────────────────────

  /**
   * Decodes and strictly parses a SAMLRequest. What it returns is unsigned
   * data: it is good for finding the service provider, nothing else.
   */
  async validateAuthnRequest(samlRequest: string): Promise<SamlAuthnRequest> {
    return (await this.parse(samlRequest)).request;
  }

  private async parse(samlRequest: string): Promise<ParsedSamlRequest> {
    try {
      const xml = await decodeSamlRequest(samlRequest);
      if (xml.length > MAX_XML_SIZE) {
        throw new BadRequestException(
          'SAMLRequest exceeds maximum allowed size',
        );
      }
      return parseAuthnRequest(xml);
    } catch (err) {
      throw this.refusal(err);
    }
  }

  /**
   * The root element's local name of a SAMLRequest (`AuthnRequest`,
   * `LogoutRequest`...), to route it; null when it does not parse (the
   * route it then takes refuses it with the reason).
   */
  async messageName(samlRequest: string): Promise<string | null> {
    try {
      const xml = await decodeSamlRequest(samlRequest);
      if (xml.length > MAX_XML_SIZE) return null;
      return parseStrictXml(xml).documentElement.localName;
    } catch {
      return null;
    }
  }

  /** A BadRequestException for any failure; the details are logged. */
  private refusal(err: unknown): BadRequestException {
    if (err instanceof BadRequestException) return err;
    if (err instanceof SamlRequestError) {
      this.logger.warn(`SAMLRequest refused: ${err.reason}`);
      return new BadRequestException(err.publicMessage);
    }
    this.logger.error('Failed to parse AuthnRequest', (err as Error).stack);
    return new BadRequestException('Invalid SAMLRequest');
  }

  /**
   * Everything the IdP checks on an AuthnRequest before it acts on it,
   * except the ACS URL (the controller's) and the replay check
   * (`claimRequestId`, once every other check has passed):
   *
   * - the service provider named by the Issuer exists and is enabled;
   * - when the SP has a certificate, the request is signed with it (an
   *   unsigned request is refused), and every field is read from what the
   *   signature covers; the signed Issuer must still be that SP;
   * - IssueInstant is within the allowed age and clock skew;
   * - Destination, when present, is this endpoint.
   */
  async receiveAuthnRequest(
    realm: Realm,
    inbound: SamlInboundRequest,
  ): Promise<AcceptedAuthnRequest> {
    const samlRequest =
      inbound.binding === 'redirect'
        ? inbound.query.samlRequest
        : inbound.samlRequest;
    if (!samlRequest) {
      throw new BadRequestException('Missing SAMLRequest parameter');
    }
    const parsed = await this.parse(samlRequest);

    const sp = await this.findSpByEntityId(realm.id, parsed.request.issuer);
    if (!sp || !sp.enabled) {
      throw new BadRequestException(
        `Unknown or disabled SAML service provider: ${parsed.request.issuer}`,
      );
    }

    try {
      let request = parsed.request;
      const signed = !!sp.certificate;
      if (inbound.binding === 'redirect') {
        // The signature travels in the query string; an XML one left in the
        // message is refused so nothing mistakes it for the one checked.
        assertNoXmlSignature(parsed.root);
        if (sp.certificate) {
          verifyRedirectSignature(
            inbound.query,
            spVerificationKey(sp.certificate),
          );
        }
      } else if (sp.certificate) {
        request = verifyEnvelopedSignature(
          parsed,
          spVerificationKey(sp.certificate),
        );
      }
      if (request.issuer !== sp.entityId) {
        throw new SamlRequestError(
          'the signed Issuer is not the service provider the request named',
          'AuthnRequest signature validation failed',
        );
      }
      this.checkIssueInstant(request);
      this.checkDestination(realm, request);

      const relayState =
        inbound.binding === 'redirect'
          ? (inbound.query.relayState ?? '')
          : (inbound.relayState ?? '');
      return { sp, request, relayState, signed };
    } catch (err) {
      throw this.refusal(err);
    }
  }

  /** Allowed clock skew between the SP and the IdP, in seconds. */
  clockSkewSeconds(): number {
    return secondsFromEnv(
      'SAML_CLOCK_SKEW_SECONDS',
      DEFAULT_CLOCK_SKEW_SECONDS,
      900,
    );
  }

  /** Maximum age of an AuthnRequest when it arrives, in seconds. */
  requestMaxAgeSeconds(): number {
    return secondsFromEnv(
      'SAML_REQUEST_MAX_AGE_SECONDS',
      DEFAULT_REQUEST_MAX_AGE_SECONDS,
      3600,
    );
  }

  /** IssueInstant as a time, or a refusal. */
  private issueInstantOf(request: TimedRequest): number {
    const value = request.issueInstant;
    if (!value || !XS_DATE_TIME.test(value)) {
      throw new SamlRequestError(
        `IssueInstant ${q(value)} is missing or not an xs:dateTime`,
        'AuthnRequest IssueInstant is missing or invalid',
      );
    }
    const zoned = /(Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`;
    const time = Date.parse(zoned);
    if (Number.isNaN(time)) {
      throw new SamlRequestError(
        `IssueInstant ${q(value)} is not a date`,
        'AuthnRequest IssueInstant is missing or invalid',
      );
    }
    return time;
  }

  checkIssueInstant(request: TimedRequest, what = 'AuthnRequest'): void {
    const issued = this.issueInstantOf(request);
    const skew = this.clockSkewSeconds() * 1000;
    const maxAge = this.requestMaxAgeSeconds() * 1000;
    const now = Date.now();
    if (issued > now + skew || issued < now - maxAge - skew) {
      throw new SamlRequestError(
        `IssueInstant ${q(request.issueInstant)} is outside the accepted window`,
        `${what} has expired or is not yet valid`,
      );
    }
  }

  /** The realm's IdP entity ID: the Issuer of everything the IdP sends. */
  issuer(realm: Realm): string {
    return `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/${realm.name}`;
  }

  /** The SSO endpoint of a realm, exactly as its metadata publishes it. */
  ssoEndpoint(realm: Realm): string {
    return samlSsoEndpoint(
      process.env['BASE_URL'] ?? 'http://localhost:3000',
      realm.name,
    );
  }

  private checkDestination(realm: Realm, request: SamlAuthnRequest): void {
    if (request.destination === null) return;
    if (request.destination !== this.ssoEndpoint(realm)) {
      throw new SamlRequestError(
        `Destination ${q(request.destination)} is not ${q(this.ssoEndpoint(realm))}`,
        'AuthnRequest Destination does not match this endpoint',
      );
    }
  }

  /**
   * Records the request's ID for its service provider; refuses an ID that
   * was already accepted and could still pass the IssueInstant check.
   *
   * The insert on the unique (SP, request ID) index is the check itself, so
   * two copies of a request arriving at once (on one process or on several
   * replicas and workers) cannot both pass. A row whose window has passed but
   * that the clean-up has not deleted yet is taken over by a conditional
   * update.
   */
  async claimRequestId(
    sp: SamlServiceProvider,
    request: TimedRequest,
    what = 'AuthnRequest',
  ): Promise<void> {
    const issued = this.issueInstantOf(request);
    const now = new Date();
    // The last moment a copy of this request could pass checkIssueInstant.
    const expiresAt = new Date(
      issued + (this.requestMaxAgeSeconds() + this.clockSkewSeconds()) * 1000,
    );
    try {
      await this.prisma.samlRequestId.create({
        data: { spId: sp.id, requestId: request.id, expiresAt },
      });
      return;
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
    }
    const { count } = await this.prisma.samlRequestId.updateMany({
      where: { spId: sp.id, requestId: request.id, expiresAt: { lte: now } },
      data: { expiresAt, createdAt: now },
    });
    if (count === 0) {
      this.logger.warn(
        `SAMLRequest refused: request ID ${q(request.id)} from ${q(sp.entityId)} was already used`,
      );
      throw new BadRequestException(`${what} has already been used`);
    }
  }

  /** Deletes request IDs whose requests can no longer pass the time check. */
  @Interval(300_000) // every 5 minutes
  async cleanupExpiredRequestIds(): Promise<void> {
    // Once per cluster, not once per process (see LeaderService).
    if (!this.leader.isLeader()) return;
    const { count } = await this.prisma.samlRequestId.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (count > 0) {
      this.logger.debug(`Cleaned up ${count} expired SAML request ID(s)`);
    }
  }

  // ─── SAML RESPONSE CREATION ────────────────────────────

  async createSamlResponse(
    realm: Realm,
    sp: SamlServiceProvider,
    user: User,
    inResponseTo?: string,
    /**
     * The ACS URL the response is posted to: the request's (already checked
     * against the SP's allowed URLs) or the SP's default. Recipient and
     * Destination must name it, or the SP rejects the response.
     */
    acsUrl: string = sp.acsUrl,
  ): Promise<string> {
    return (
      await this.issueSamlResponse(realm, sp, user, { inResponseTo, acsUrl })
    ).samlResponse;
  }

  /**
   * A signed SAML Response for `user` at `sp`. Without `inResponseTo` it is
   * unsolicited (IdP-initiated SSO). `sessionIndex` is the SessionIndex the
   * SP will name in a LogoutRequest; a new one when not given.
   */
  async issueSamlResponse(
    realm: Realm,
    sp: SamlServiceProvider,
    user: User,
    options: {
      inResponseTo?: string | null;
      acsUrl?: string;
      sessionIndex?: string;
      nameIdFormat?: string;
    } = {},
  ): Promise<IssuedSamlResponse> {
    const inResponseTo = options.inResponseTo || undefined;
    const acsUrl = options.acsUrl ?? sp.acsUrl;
    const signingKey = await this.lookups.activeSigningKey(realm.id);

    if (!signingKey) {
      throw new BadRequestException('Realm has no active signing key');
    }

    const issuer = this.issuer(realm);
    const now = new Date();
    const notBefore = new Date(now.getTime() - 60_000); // 1 min clock skew
    const notOnOrAfter = new Date(now.getTime() + 5 * 60_000); // 5 min validity
    const sessionNotOnOrAfter = new Date(now.getTime() + 8 * 3600_000); // 8h session
    const responseId = `_${randomUUID()}`;
    const assertionId = `_${randomUUID()}`;

    const nameIdFormat = options.nameIdFormat ?? sp.nameIdFormat;
    const nameId = this.resolveNameId(nameIdFormat, user);
    const sessionIndex = options.sessionIndex ?? `_${randomUUID()}`;
    const algorithm = signingAlgorithmName(sp.signatureAlgorithm);

    const certificatePem =
      sp.signAssertions || sp.signResponses
        ? (await samlIdpCertificate(realm.id, signingKey)).toString()
        : undefined;
    const attributeStatement = await this.buildAttributeStatement(sp, user);

    const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" IssueInstant="${now.toISOString()}" Version="2.0">
  <saml:Issuer>${this.escapeXml(issuer)}</saml:Issuer>
  <saml:Subject>
    <saml:NameID Format="${this.escapeXml(nameIdFormat)}">${this.escapeXml(nameId)}</saml:NameID>
    <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
      <saml:SubjectConfirmationData${inResponseTo ? ` InResponseTo="${this.escapeXml(inResponseTo)}"` : ''} NotOnOrAfter="${notOnOrAfter.toISOString()}" Recipient="${this.escapeXml(acsUrl)}" />
    </saml:SubjectConfirmation>
  </saml:Subject>
  <saml:Conditions NotBefore="${notBefore.toISOString()}" NotOnOrAfter="${notOnOrAfter.toISOString()}">
    <saml:AudienceRestriction>
      <saml:Audience>${this.escapeXml(sp.entityId)}</saml:Audience>
    </saml:AudienceRestriction>
  </saml:Conditions>
  <saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="${this.escapeXml(sessionIndex)}" SessionNotOnOrAfter="${sessionNotOnOrAfter.toISOString()}">
    <saml:AuthnContext>
      <saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef>
    </saml:AuthnContext>
  </saml:AuthnStatement>
  ${attributeStatement}
</saml:Assertion>`;

    // Sign the assertion if configured
    let signedAssertion = assertion;
    if (sp.signAssertions) {
      signedAssertion = signEnveloped(
        assertion,
        assertionId,
        signingKey.privateKey,
        algorithm,
        certificatePem,
      );
    }

    const response = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" Destination="${this.escapeXml(acsUrl)}" ID="${responseId}"${inResponseTo ? ` InResponseTo="${this.escapeXml(inResponseTo)}"` : ''} IssueInstant="${now.toISOString()}" Version="2.0">
  <saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${this.escapeXml(issuer)}</saml:Issuer>
  <samlp:Status>
    <samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success" />
  </samlp:Status>
  ${signedAssertion}
</samlp:Response>`;

    // Optionally sign the entire response
    let finalResponse = response;
    if (sp.signResponses) {
      finalResponse = signEnveloped(
        response,
        responseId,
        signingKey.privateKey,
        algorithm,
        certificatePem,
      );
    }

    return {
      samlResponse: Buffer.from(finalResponse, 'utf-8').toString('base64'),
      nameId,
      nameIdFormat,
      sessionIndex,
    };
  }

  async issueSamlError(
    realm: Realm,
    sp: SamlServiceProvider,
    requestId: string,
    acsUrl: string,
    status: 'NoPassive' | 'InvalidNameIDPolicy',
  ): Promise<string> {
    const id = `_${randomUUID()}`;
    let xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" Destination="${this.escapeXml(acsUrl)}" ID="${id}" InResponseTo="${this.escapeXml(requestId)}" IssueInstant="${new Date().toISOString()}" Version="2.0">
  <saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${this.escapeXml(this.issuer(realm))}</saml:Issuer>
  <samlp:Status>
    <samlp:StatusCode Value="${STATUS_RESPONDER}">
      <samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:${status}" />
    </samlp:StatusCode>
  </samlp:Status>
</samlp:Response>`;
    if (sp.signResponses) {
      const key = await this.lookups.activeSigningKey(realm.id);
      if (!key)
        throw new BadRequestException('Realm has no active signing key');
      xml = signEnveloped(
        xml,
        id,
        key.privateKey,
        signingAlgorithmName(sp.signatureAlgorithm),
        (await samlIdpCertificate(realm.id, key)).toString(),
      );
    }
    return Buffer.from(xml).toString('base64');
  }

  // ─── FIND SP ───────────────────────────────────────────

  async findSpByEntityId(
    realmId: string,
    entityId: string,
  ): Promise<SamlServiceProvider | null> {
    return this.prisma.samlServiceProvider.findUnique({
      where: { realmId_entityId: { realmId, entityId } },
    });
  }

  // ─── CRUD (called by admin controller) ─────────────────

  async createSp(realm: Realm, data: CreateSamlSpDto) {
    const attributeStatements = await this.checkedAttributeStatements(
      realm,
      data.attributeStatements,
    );
    this.checkIdpInitiated(
      data.idpInitiatedSsoEnabled ?? false,
      data.idpInitiatedSsoUrlName ?? null,
    );
    return this.uniqueUrlName(() =>
      this.prisma.samlServiceProvider.create({
        data: {
          realmId: realm.id,
          entityId: data.entityId,
          name: data.name,
          enabled: data.enabled ?? true,
          acsUrl: data.acsUrl,
          sloUrl: data.sloUrl ?? null,
          sloBinding: data.sloBinding ?? 'redirect',
          frontchannelLogout: data.frontchannelLogout ?? true,
          signatureAlgorithm: data.signatureAlgorithm ?? 'rsa-sha256',
          idpInitiatedSsoEnabled: data.idpInitiatedSsoEnabled ?? false,
          idpInitiatedSsoUrlName: data.idpInitiatedSsoUrlName ?? null,
          idpInitiatedSsoRelayState: data.idpInitiatedSsoRelayState ?? null,
          certificate: data.certificate ?? null,
          nameIdFormat:
            data.nameIdFormat ??
            'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
          signAssertions: data.signAssertions ?? true,
          signResponses: data.signResponses ?? true,
          ...(attributeStatements ? { attributeStatements } : {}),
          validRedirectUris: data.validRedirectUris ?? [],
        },
      }),
    );
  }

  /**
   * IdP-initiated SSO needs the name its link is reached by. The link
   * starts an unsolicited Response, so it is off unless an admin turns it
   * on for the service provider.
   */
  private checkIdpInitiated(enabled: boolean, urlName: string | null): void {
    if (enabled && !urlName) {
      throw new BadRequestException(
        'idpInitiatedSsoUrlName is required when idpInitiatedSsoEnabled is true',
      );
    }
  }

  /** A write, with a clash on the IdP-initiated SSO name reported as 409. */
  private async uniqueUrlName<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      const e = err as { code?: string; meta?: { target?: unknown } };
      if (
        e.code === 'P2002' &&
        JSON.stringify(e.meta?.target ?? '').includes('idp_initiated')
      ) {
        throw new ConflictException(
          'Another SAML service provider of this realm uses this idpInitiatedSsoUrlName',
        );
      }
      throw err;
    }
  }

  /** An SP-initiated or IdP-initiated SSO link name's service provider. */
  async findSpByUrlName(
    realm: Realm,
    urlName: string,
  ): Promise<SamlServiceProvider | null> {
    return this.prisma.samlServiceProvider.findFirst({
      where: { realmId: realm.id, idpInitiatedSsoUrlName: urlName },
    });
  }

  /**
   * An `attributeStatements` setting checked (shape, and that every custom
   * attribute it reads exists in the realm), as stored; undefined when the
   * request has none.
   */
  private async checkedAttributeStatements(
    realm: Realm,
    value: unknown,
  ): Promise<Prisma.InputJsonObject | undefined> {
    if (value === undefined) return undefined;
    const checked = checkAttributeStatements(value);
    if (!checked.ok) throw new BadRequestException(checked.errors);
    const names = customAttributeNames(checked.config);
    if (names.length > 0) {
      const found = await this.prisma.customAttribute.findMany({
        where: { realmId: realm.id, name: { in: names } },
        select: { name: true },
      });
      const missing = names.filter((n) => !found.some((f) => f.name === n));
      if (missing.length > 0) {
        throw new BadRequestException(
          `attributeStatements: '${missing.join("', '")}' is neither a user field (${USER_FIELDS.join(', ')}) nor a custom attribute of the realm`,
        );
      }
    }
    return checked.config as unknown as Prisma.InputJsonObject;
  }

  async findAllSps(realm: Realm) {
    return this.prisma.samlServiceProvider.findMany({
      where: { realmId: realm.id },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findSpById(realm: Realm, id: string) {
    return this.prisma.samlServiceProvider.findFirst({
      where: { id, realmId: realm.id },
    });
  }

  async updateSp(realm: Realm, id: string, data: UpdateSamlSpDto) {
    // Ensure the SP belongs to this realm
    const existing = await this.prisma.samlServiceProvider.findFirst({
      where: { id, realmId: realm.id },
    });
    if (!existing) {
      throw new BadRequestException('SAML service provider not found');
    }

    this.checkIdpInitiated(
      data.idpInitiatedSsoEnabled ?? existing.idpInitiatedSsoEnabled,
      data.idpInitiatedSsoUrlName !== undefined
        ? data.idpInitiatedSsoUrlName
        : existing.idpInitiatedSsoUrlName,
    );

    const updateData: Record<string, unknown> = {};
    if (data.entityId !== undefined) updateData['entityId'] = data.entityId;
    if (data.name !== undefined) updateData['name'] = data.name;
    if (data.enabled !== undefined) updateData['enabled'] = data.enabled;
    for (const key of [
      'sloBinding',
      'frontchannelLogout',
      'signatureAlgorithm',
      'idpInitiatedSsoEnabled',
      'idpInitiatedSsoUrlName',
      'idpInitiatedSsoRelayState',
    ] as const) {
      if (data[key] !== undefined) updateData[key] = data[key];
    }
    if (data.acsUrl !== undefined) updateData['acsUrl'] = data.acsUrl;
    if (data.sloUrl !== undefined) updateData['sloUrl'] = data.sloUrl;
    if (data.certificate !== undefined)
      updateData['certificate'] = data.certificate;
    if (data.nameIdFormat !== undefined)
      updateData['nameIdFormat'] = data.nameIdFormat;
    if (data.signAssertions !== undefined)
      updateData['signAssertions'] = data.signAssertions;
    if (data.signResponses !== undefined)
      updateData['signResponses'] = data.signResponses;
    if (data.validRedirectUris !== undefined)
      updateData['validRedirectUris'] = data.validRedirectUris;
    if (data.attributeStatements !== undefined) {
      updateData['attributeStatements'] = await this.checkedAttributeStatements(
        realm,
        data.attributeStatements,
      );
    }

    return this.uniqueUrlName(() =>
      this.prisma.samlServiceProvider.update({
        where: { id },
        data: updateData,
      }),
    );
  }

  /**
   * The service provider settings in SAML metadata, pasted (`xml`) or
   * fetched from `url` over the SSRF-safe client (no private addresses
   * unless the deployment allows them; paste the XML for an SP on the
   * internal network). Nothing is stored: the admin reviews the fields and
   * saves the service provider.
   */
  async readSpMetadata(input: {
    xml?: string;
    url?: string;
  }): Promise<SpMetadataImport> {
    let xml = input.xml;
    if (!xml && input.url) {
      if (!isSamlEndpointUrl(input.url)) {
        throw new BadRequestException('The metadata URL must be an https URL');
      }
      let result;
      try {
        result = await safeGet(
          input.url,
          {
            Accept: 'application/samlmetadata+xml, application/xml, text/xml',
          },
          { timeoutMs: 10_000, maxBytes: MAX_SP_METADATA_SIZE },
        );
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          throw new BadRequestException(
            'The metadata URL is not allowed (it is not a public address). Paste the metadata XML instead.',
          );
        }
        if (err instanceof ResponseTooLargeError) {
          throw new BadRequestException('The metadata is too large.');
        }
        throw new BadRequestException('The metadata URL could not be fetched.');
      }
      if (result.statusCode !== 200) {
        throw new BadRequestException(
          `The metadata URL answered with HTTP ${result.statusCode}.`,
        );
      }
      xml = result.body;
    }
    if (!xml) {
      throw new BadRequestException('Send the metadata XML or its URL.');
    }
    try {
      return parseSpMetadata(xml);
    } catch (err) {
      if (err instanceof SpMetadataError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  async deleteSp(realm: Realm, id: string) {
    const existing = await this.prisma.samlServiceProvider.findFirst({
      where: { id, realmId: realm.id },
    });
    if (!existing) {
      throw new BadRequestException('SAML service provider not found');
    }

    return this.prisma.samlServiceProvider.delete({ where: { id } });
  }

  // ─── PRIVATE HELPERS ───────────────────────────────────

  private resolveNameId(format: string, user: User): string {
    return nameIdResolvers.get(format)?.(user) ?? user.username;
  }

  /**
   * The assertion's AttributeStatement: the five default attributes and
   * what the provider's `attributeStatements` adds (see
   * saml-attribute-statements.ts).
   */
  private async buildAttributeStatement(
    sp: SamlServiceProvider,
    user: User,
  ): Promise<string> {
    const config = readAttributeStatements(sp.attributeStatements);
    const attrs: { name: string; format: NameFormat; values: string[] }[] = [];
    const add = (name: string, format: NameFormat, values: string[]) => {
      if (values.length > 0) attrs.push({ name, format, values });
    };

    if (config.includeDefaults) {
      if (user.email) add('email', 'basic', [user.email]);
      if (user.firstName) add('firstName', 'basic', [user.firstName]);
      if (user.lastName) add('lastName', 'basic', [user.lastName]);
      add('username', 'basic', [user.username]);
      add('uid', 'basic', [user.id]);
    }
    if (config.roles) {
      const grants = await this.userGrants(user.id);
      const roles = [...grants.realmRoles];
      if (config.roles.clientId) {
        roles.push(
          ...(grants.resourceAccess[config.roles.clientId]?.roles ?? []),
        );
      }
      add(config.roles.name, config.roles.nameFormat, [...new Set(roles)]);
    }
    if (config.groups) {
      add(
        config.groups.name,
        config.groups.nameFormat,
        await this.groupValues(user.id, config.groups.fullPath),
      );
    }
    if (config.attributes.length > 0) {
      const custom = await this.customAttributeValues(user.id, config);
      for (const a of config.attributes) {
        let value: string | null | undefined;
        if (a.source === 'static') value = a.value;
        else if (isUserField(a.value)) value = user[a.value];
        else value = custom.get(a.value);
        add(a.name, a.nameFormat, value ? [value] : []);
      }
    }

    if (attrs.length === 0) return '';

    const valueXml = (v: string) =>
      `      <saml:AttributeValue xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">${this.escapeXml(v)}</saml:AttributeValue>`;
    const attrXml = attrs
      .map(
        (a) =>
          `    <saml:Attribute Name="${this.escapeXml(a.name)}" NameFormat="${NAME_FORMATS[a.format]}">
${a.values.map(valueXml).join('\n')}
    </saml:Attribute>`,
      )
      .join('\n');

    return `<saml:AttributeStatement>
${attrXml}
  </saml:AttributeStatement>`;
  }

  /** The user's roles as tokens see them (groups and composites included). */
  private async userGrants(userId: string): Promise<UserGrants> {
    const attributes = this.customAttributes;
    if (!attributes) {
      return loadUserGrants(
        this.prisma,
        { getOidcClaimsForUser: () => Promise.resolve({}) },
        userId,
      );
    }
    return this.lookups.userGrants(userId, () =>
      loadUserGrants(this.prisma, attributes, userId),
    );
  }

  /** The names (or `/parent/child` paths) of the user's groups, sorted. */
  private async groupValues(
    userId: string,
    fullPath: boolean,
  ): Promise<string[]> {
    const memberships = await this.prisma.userGroup.findMany({
      where: { userId },
      select: { group: { select: { id: true, name: true, parentId: true } } },
    });
    if (!fullPath) {
      return memberships.map((m) => m.group.name).sort();
    }
    const paths: string[] = [];
    for (const { group } of memberships) {
      const names = [group.name];
      const seen = new Set([group.id]);
      let parentId = group.parentId;
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = await this.prisma.group.findUnique({
          where: { id: parentId },
          select: { name: true, parentId: true },
        });
        if (!parent) break;
        names.unshift(parent.name);
        parentId = parent.parentId;
      }
      paths.push(`/${names.join('/')}`);
    }
    return paths.sort();
  }

  /** The user's values of the custom attributes a setting reads. */
  private async customAttributeValues(
    userId: string,
    config: SamlAttributeStatements,
  ): Promise<Map<string, string>> {
    const names = customAttributeNames(config);
    if (names.length === 0) return new Map();
    const values = await this.prisma.userAttribute.findMany({
      where: { userId, attribute: { name: { in: names } } },
      select: { value: true, attribute: { select: { name: true } } },
    });
    return new Map(values.map((v) => [v.attribute.name, v.value]));
  }

  private escapeXml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }
}
