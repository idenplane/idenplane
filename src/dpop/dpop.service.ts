import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { CryptoService } from '../crypto/crypto.service.js';
import { ClientAssertionReplayCache } from '../client-auth/client-assertion-replay.js';
import { MTLS_CONFIG, type MtlsConfig } from '../mtls/mtls-config.js';
import {
  DpopProofError,
  dpopProofMaxAgeSeconds,
  verifyDpopProof,
  type VerifiedDpopProof,
} from './dpop-proof.js';

/** Length of a nonce's MAC, in hex characters (128 bits). */
const NONCE_MAC_LENGTH = 32;

/** What a request carries that a proof is checked against. */
export interface DpopRequest {
  /** The DPoP header value(s). */
  proof: string | string[] | undefined;
  /** The HTTP method. */
  method: string;
}

export interface DpopVerifyOptions {
  /**
   * The endpoint's path below the server's base URL, such as
   * `/realms/acme/protocol/openid-connect/token`.
   */
  path: string;
  /** The access token the proof accompanies (a resource request). */
  accessToken?: string;
  /** The proof must carry a current server nonce (§8). */
  requireNonce?: boolean;
}

/**
 * DPoP proof validation (RFC 9449 §4.3) for every endpoint that accepts
 * proofs: the stateless checks of {@link verifyDpopProof}, then the server
 * nonce (§8) where the realm requires one, then the `jti` replay check
 * (§11.1), which runs last so a refused proof does not use up its `jti`.
 *
 * `htu` is compared with the endpoint under BASE_URL, the external URL the
 * issuer and every endpoint in discovery are built from, and under
 * MTLS_BASE_URL when that is set (RFC 8705 §5 endpoint aliases). The URL the
 * request reached the process with is not used: behind a proxy it is not
 * the one the client called.
 *
 * The `jti`s are kept in the store the private_key_jwt replay check uses
 * (Redis, or the database without it), so a proof is accepted once across a
 * cluster.
 */
@Injectable()
export class DpopService {
  /** See dpopProofMaxAgeSeconds. Read once. */
  readonly maxAgeSeconds = dpopProofMaxAgeSeconds();

  constructor(
    private readonly replay: ClientAssertionReplayCache,
    private readonly crypto: CryptoService,
    @Optional()
    @Inject(MTLS_CONFIG)
    private readonly mtls?: Pick<MtlsConfig, 'baseUrl'>,
  ) {}

  /** The URIs a request to `path` may have been sent to. */
  endpointUrls(path: string): string[] {
    const base = process.env['BASE_URL'] ?? 'http://localhost:3000';
    const urls = [`${base}${path}`];
    if (this.mtls?.baseUrl) urls.push(`${this.mtls.baseUrl}${path}`);
    return urls;
  }

  /** The path of one of a realm's OpenID Connect endpoints. */
  static protocolPath(realm: Pick<Realm, 'name'>, endpoint: string): string {
    return `/realms/${realm.name}/protocol/openid-connect/${endpoint}`;
  }

  /**
   * Checks the request's proof. Throws {@link DpopProofError}: with
   * `use_dpop_nonce` when only the nonce is missing or stale, so the caller
   * can answer with a fresh one.
   */
  async verify(
    realm: Pick<Realm, 'id'>,
    request: DpopRequest,
    options: DpopVerifyOptions,
  ): Promise<VerifiedDpopProof> {
    const proof = await verifyDpopProof({
      proof: request.proof,
      method: request.method,
      urls: this.endpointUrls(options.path),
      accessToken: options.accessToken,
      maxAgeSeconds: this.maxAgeSeconds,
    });
    if (
      options.requireNonce &&
      (proof.nonce === undefined || !this.isCurrentNonce(realm, proof.nonce))
    ) {
      throw new DpopProofError('nonce');
    }
    // Remembered until the proof's iat leaves the window: a copy presented
    // later is refused by the iat check instead.
    const until = new Date((proof.iat + this.maxAgeSeconds) * 1000);
    if (!(await this.replay.claimDpopProof(proof.jkt, proof.jti, until))) {
      throw new DpopProofError('replayed');
    }
    return proof;
  }

  /**
   * A server nonce for the realm (§8.1). Stateless, so any replica accepts
   * one another issued: the period it was issued in, and a MAC of the realm
   * and that period under the server's HMAC key. One period is as long as
   * the proof window; the current and the previous period are accepted.
   */
  issueNonce(realm: Pick<Realm, 'id'>, now = Date.now()): string {
    const period = this.noncePeriod(now);
    return `${period.toString(36)}.${this.nonceMac(realm, period)}`;
  }

  /** Whether `nonce` is one {@link issueNonce} gave out recently. */
  isCurrentNonce(
    realm: Pick<Realm, 'id'>,
    nonce: string,
    now = Date.now(),
  ): boolean {
    const match = /^([0-9a-z]{1,12})\.([0-9a-f]+)$/.exec(nonce);
    if (!match) return false;
    const period = parseInt(match[1], 36);
    const current = this.noncePeriod(now);
    if (period !== current && period !== current - 1) return false;
    const expected = Buffer.from(this.nonceMac(realm, period), 'utf8');
    const presented = Buffer.from(match[2], 'utf8');
    return (
      expected.length === presented.length &&
      timingSafeEqual(expected, presented)
    );
  }

  private noncePeriod(now: number): number {
    return Math.floor(now / 1000 / this.maxAgeSeconds);
  }

  private nonceMac(realm: Pick<Realm, 'id'>, period: number): string {
    return this.crypto
      .hmac('dpop-nonce', `${realm.id}:${period}`)
      .slice(0, NONCE_MAC_LENGTH);
  }
}
