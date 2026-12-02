import { createHmac } from 'crypto';

/**
 * How a webhook delivery is signed.
 *
 * `X-Idenplane-Signature: t=<unix seconds>,v1=<hex>` is the signature
 * receivers should check: `v1` is HMAC-SHA256(secret, `${t}.${body}`), so
 * the time of sending is covered by the signature and a receiver can refuse
 * a message older than its tolerance window (a replayed one). `t` is set
 * when each attempt is sent, so a retry carries a fresh timestamp.
 *
 * `X-Webhook-Signature: sha256=<hex>` (HMAC-SHA256 of the body alone) and
 * `X-Webhook-Timestamp` are still sent so existing receivers keep working.
 * They are deprecated: the timestamp is not signed, so a captured message
 * verifies forever.
 */
export const SIGNATURE_HEADER = 'X-Idenplane-Signature';
export const LEGACY_SIGNATURE_HEADER = 'X-Webhook-Signature';
export const LEGACY_TIMESTAMP_HEADER = 'X-Webhook-Timestamp';

/** The deprecated body-only signature: `sha256=<hex>`. */
export function signWebhookBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/** The v1 signature: hex HMAC-SHA256 of `${timestamp}.${body}`. */
export function signWebhookV1(
  secret: string,
  timestamp: number,
  body: string,
): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
}

/** Every header of one delivery attempt, signed at `now`. */
export function webhookHeaders(
  secret: string,
  body: string,
  now: Date = new Date(),
): Record<string, string> {
  const timestamp = Math.floor(now.getTime() / 1000);
  return {
    'Content-Type': 'application/json',
    [SIGNATURE_HEADER]: `t=${timestamp},v1=${signWebhookV1(secret, timestamp, body)}`,
    [LEGACY_SIGNATURE_HEADER]: signWebhookBody(secret, body),
    [LEGACY_TIMESTAMP_HEADER]: now.toISOString(),
    'User-Agent': 'Idenplane-Webhook/1.0',
  };
}
