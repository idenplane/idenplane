import { describe, expect, it } from 'vitest';
import {
  constructWebhookEvent,
  verifyWebhookSignature,
  WebhookVerificationError,
  type VerifyWebhookOptions,
} from '../webhooks.js';

// Signed exactly as the server signs (src/webhooks/webhook-signature.ts).
const secret = 'whsec-test';
const body = JSON.stringify({
  eventType: 'user.login',
  timestamp: '2026-12-01T10:00:00.000Z',
  realmId: 'r1',
  userId: 'u1',
});
const t = 1_700_000_000; // 2023: long out of range of the real clock

// Known answers, computed with Node's createHmac('sha256', key) over
// `${t}.${body}`, as the server signs: with 'whsec-test' and 'old-secret'.
const V1 = '41532f2106a4a814d2e8c5d56574317b2f19ea59084150a166aa6eafea510954';
const V1_OLD_KEY =
  '1ba8e3816b7fd3fb246f4a3fef7e2a3b3abff88eb207c6d711d6a7f632d42551';
const header = `t=${t},v1=${V1}`;

/** HMAC-SHA256 hex of `${ts}.${body}`, for a timestamp from the live clock. */
async function sign(ts: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${ts}.${body}`),
  );
  return Array.from(new Uint8Array(mac), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

async function codeOf(options: VerifyWebhookOptions): Promise<string> {
  try {
    await verifyWebhookSignature(options);
    return 'ok';
  } catch (err) {
    expect(err).toBeInstanceOf(WebhookVerificationError);
    return (err as WebhookVerificationError).code;
  }
}

describe('verifyWebhookSignature', () => {
  const base = { payload: body, signatureHeader: header, secret, now: t };

  it('accepts a delivery signed by the server, as a string, bytes or an ArrayBuffer', async () => {
    expect(await codeOf(base)).toBe('ok');
    expect(
      await codeOf({ ...base, payload: new TextEncoder().encode(body) }),
    ).toBe('ok');
    expect(
      await codeOf({ ...base, payload: new TextEncoder().encode(body).buffer }),
    ).toBe('ok');
  });

  it('accepts a timestamp inside the tolerance window, either way', async () => {
    expect(await codeOf({ ...base, now: t + 300 })).toBe('ok');
    expect(await codeOf({ ...base, now: t - 300 })).toBe('ok');
  });

  it('refuses a replayed (old) or future-dated delivery', async () => {
    expect(await codeOf({ ...base, now: t + 301 })).toBe(
      'timestamp_out_of_range',
    );
    expect(await codeOf({ ...base, now: t - 301 })).toBe(
      'timestamp_out_of_range',
    );
    expect(
      await codeOf({ ...base, now: t + 1000, toleranceSeconds: 2000 }),
    ).toBe('ok');
  });

  it('refuses a re-dated header: the timestamp is signed', async () => {
    const redated = `t=${t + 600},v1=${V1}`;
    expect(
      await codeOf({ ...base, signatureHeader: redated, now: t + 600 }),
    ).toBe('signature_mismatch');
  });

  it('refuses a changed body or the wrong secret', async () => {
    expect(await codeOf({ ...base, payload: `${body} ` })).toBe(
      'signature_mismatch',
    );
    expect(await codeOf({ ...base, secret: 'other-secret' })).toBe(
      'signature_mismatch',
    );
  });

  it('accepts any matching v1 and ignores unknown parts', async () => {
    const rotating = `t=${t},v1=${V1_OLD_KEY},v1=${V1},v9=zz`;
    expect(await codeOf({ ...base, signatureHeader: rotating })).toBe('ok');
    const oldOnly = `t=${t},v1=${V1_OLD_KEY}`;
    expect(await codeOf({ ...base, signatureHeader: oldOnly })).toBe(
      'signature_mismatch',
    );
  });

  it('refuses a missing or malformed header', async () => {
    expect(await codeOf({ ...base, signatureHeader: undefined })).toBe(
      'missing_header',
    );
    expect(await codeOf({ ...base, signatureHeader: '' })).toBe(
      'missing_header',
    );
    for (const bad of [
      `v1=${V1}`,
      `t=${t}`,
      `t=abc,v1=${V1}`,
      `sha256=${V1}`,
      `t=${t},v1=nothex`,
    ]) {
      expect(await codeOf({ ...base, signatureHeader: bad })).toBe(
        'malformed_header',
      );
    }
  });

  it('uses the clock by default', async () => {
    const now = Math.floor(Date.now() / 1000);
    const fresh = `t=${now},v1=${await sign(now)}`;
    expect(
      await codeOf({ payload: body, signatureHeader: fresh, secret }),
    ).toBe('ok');
    expect(
      await codeOf({ payload: body, signatureHeader: header, secret }),
    ).toBe('timestamp_out_of_range');
  });
});

describe('constructWebhookEvent', () => {
  it('returns the parsed body of a verified delivery', async () => {
    const event = await constructWebhookEvent({
      payload: new TextEncoder().encode(body),
      signatureHeader: header,
      secret,
      now: t,
    });
    expect(event).toEqual(JSON.parse(body));
    expect(event.eventType).toBe('user.login');
  });

  it('does not parse a delivery that fails verification', async () => {
    await expect(
      constructWebhookEvent({
        payload: body,
        signatureHeader: header,
        secret: 'wrong',
        now: t,
      }),
    ).rejects.toMatchObject({ code: 'signature_mismatch' });
  });
});
