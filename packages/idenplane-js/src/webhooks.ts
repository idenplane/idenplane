/**
 * Verifies Idenplane webhook deliveries.
 *
 * Every delivery carries `X-Idenplane-Signature: t=<unix seconds>,v1=<hex>`,
 * where `v1` is HMAC-SHA256(secret, `${t}.${rawBody}`). The timestamp is
 * signed with the body, so a message older than the tolerance window (a
 * replayed one) is refused.
 *
 * Uses the Web Crypto API only: it runs on Node.js 18+, Deno, Bun,
 * Cloudflare Workers and the Next.js Edge runtime.
 *
 * @example
 * ```typescript
 * import { constructWebhookEvent } from 'idenplane-sdk/webhooks';
 *
 * app.post('/webhooks/idenplane', express.raw({ type: 'application/json' }), async (req, res) => {
 *   const event = await constructWebhookEvent({
 *     payload: req.body,
 *     signatureHeader: req.header('X-Idenplane-Signature'),
 *     secret: process.env.WEBHOOK_SIGNING_SECRET!,
 *   });
 *   // ...handle event.eventType
 *   res.sendStatus(200);
 * });
 * ```
 */

/** The header that carries the signature (header names are case-insensitive). */
export const WEBHOOK_SIGNATURE_HEADER = 'X-Idenplane-Signature';

/** How far `t` may be from the receiver's clock, by default. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

export type WebhookVerificationErrorCode =
  | 'missing_header'
  | 'malformed_header'
  | 'timestamp_out_of_range'
  | 'signature_mismatch';

export class WebhookVerificationError extends Error {
  constructor(
    readonly code: WebhookVerificationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WebhookVerificationError';
  }
}

export interface VerifyWebhookOptions {
  /**
   * The raw request body, exactly as received. A body parsed and
   * serialized again (key order, whitespace) does not verify.
   */
  payload: string | Uint8Array | ArrayBuffer;
  /** The value of the `X-Idenplane-Signature` header. */
  signatureHeader: string | null | undefined;
  /** The webhook's signing secret. */
  secret: string;
  /**
   * How many seconds `t` may be from now, either way (default 300). Keep it
   * short: it is how long a captured message can be replayed.
   */
  toleranceSeconds?: number;
  /** The current time in Unix seconds (default: the clock). For tests. */
  now?: number;
}

/** A delivery's JSON body: the event type, time and realm, and its fields. */
export interface IdenplaneWebhookEvent {
  eventType: string;
  timestamp: string;
  realmId: string;
  [field: string]: unknown;
}

const encoder = new TextEncoder();

function bodyBytes(payload: VerifyWebhookOptions['payload']): Uint8Array {
  if (typeof payload === 'string') return encoder.encode(payload);
  if (payload instanceof Uint8Array) return payload;
  return new Uint8Array(payload);
}

function parseHeader(header: string): { t: number; signatures: string[] } {
  let t = NaN;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't' && /^\d+$/.test(value)) t = Number(value);
    else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(value)) {
      signatures.push(value.toLowerCase());
    }
  }
  return { t, signatures };
}

async function hmacHex(secret: string, data: BufferSource): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(
    await globalThis.crypto.subtle.sign('HMAC', key, data),
  );
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two strings of the same length. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Checks a delivery's signature and its age. Resolves when the message is
 * authentic and recent; rejects with a {@link WebhookVerificationError}
 * otherwise. Any `v1` in the header may match (more than one is sent while
 * a secret is being rotated), and parts it does not know are ignored.
 */
export async function verifyWebhookSignature(
  options: VerifyWebhookOptions,
): Promise<void> {
  const header = options.signatureHeader?.trim();
  if (!header) {
    throw new WebhookVerificationError(
      'missing_header',
      `No ${WEBHOOK_SIGNATURE_HEADER} header`,
    );
  }
  const { t, signatures } = parseHeader(header);
  if (!Number.isSafeInteger(t) || signatures.length === 0) {
    throw new WebhookVerificationError(
      'malformed_header',
      `${WEBHOOK_SIGNATURE_HEADER} must be t=<unix seconds>,v1=<hex>`,
    );
  }
  const tolerance =
    options.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > tolerance) {
    throw new WebhookVerificationError(
      'timestamp_out_of_range',
      `The signature timestamp is more than ${tolerance}s from now`,
    );
  }
  const body = bodyBytes(options.payload);
  const signed = new Uint8Array(encoder.encode(`${t}.`).length + body.length);
  signed.set(encoder.encode(`${t}.`), 0);
  signed.set(body, signed.length - body.length);
  const expected = await hmacHex(options.secret, signed);
  // Compare every candidate, so the time taken does not tell which matched.
  let matched = false;
  for (const signature of signatures) {
    if (timingSafeEqual(signature, expected)) matched = true;
  }
  if (!matched) {
    throw new WebhookVerificationError(
      'signature_mismatch',
      'The signature does not match the body',
    );
  }
}

/**
 * Verifies a delivery (see {@link verifyWebhookSignature}) and returns its
 * parsed JSON body.
 */
export async function constructWebhookEvent<
  T extends IdenplaneWebhookEvent = IdenplaneWebhookEvent,
>(options: VerifyWebhookOptions): Promise<T> {
  await verifyWebhookSignature(options);
  const text =
    typeof options.payload === 'string'
      ? options.payload
      : new TextDecoder().decode(bodyBytes(options.payload));
  return JSON.parse(text) as T;
}
