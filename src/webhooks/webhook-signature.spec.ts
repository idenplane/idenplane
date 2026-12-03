import { createHmac } from 'crypto';
import {
  LEGACY_SIGNATURE_HEADER,
  LEGACY_TIMESTAMP_HEADER,
  MESSAGE_ID_HEADER,
  SIGNATURE_HEADER,
  signWebhookBody,
  signWebhookV1,
  webhookHeaders,
} from './webhook-signature.js';

describe('webhook signature', () => {
  const secret = 'whsec-test';
  const body = '{"eventType":"user.login","realmId":"r1"}';
  const now = new Date('2026-12-01T10:00:00.500Z');
  const t = Math.floor(now.getTime() / 1000);

  it('signs the timestamp and the body together in X-Idenplane-Signature', () => {
    const headers = webhookHeaders(secret, body, now);
    const expected = createHmac('sha256', secret)
      .update(`${t}.${body}`)
      .digest('hex');
    expect(headers[SIGNATURE_HEADER]).toBe(`t=${t},v1=${expected}`);
  });

  it('gives a different v1 for another timestamp, so an old one cannot be re-dated', () => {
    expect(signWebhookV1(secret, t, body)).not.toBe(
      signWebhookV1(secret, t + 1, body),
    );
  });

  it('gives a different v1 for another body or another secret', () => {
    const v1 = signWebhookV1(secret, t, body);
    expect(signWebhookV1(secret, t, `${body} `)).not.toBe(v1);
    expect(signWebhookV1('other-secret', t, body)).not.toBe(v1);
  });

  it('keeps the deprecated body-only signature and timestamp headers', () => {
    const headers = webhookHeaders(secret, body, now);
    expect(headers[LEGACY_SIGNATURE_HEADER]).toBe(
      `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    );
    expect(headers[LEGACY_SIGNATURE_HEADER]).toBe(
      signWebhookBody(secret, body),
    );
    expect(headers[LEGACY_TIMESTAMP_HEADER]).toBe(now.toISOString());
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['User-Agent']).toBe('Idenplane-Webhook/1.0');
  });

  it('names the message in X-Idenplane-Message-Id when it has an id', () => {
    expect(webhookHeaders(secret, body, now, 'evt-1')).toMatchObject({
      [MESSAGE_ID_HEADER]: 'evt-1',
    });
    expect(webhookHeaders(secret, body, now)).not.toHaveProperty(
      MESSAGE_ID_HEADER,
    );
  });

  it('uses the current time by default', () => {
    const before = Math.floor(Date.now() / 1000);
    const header = webhookHeaders(secret, body)[SIGNATURE_HEADER];
    const after = Math.floor(Date.now() / 1000);
    const sent = Number(/^t=(\d+),v1=[a-f0-9]{64}$/.exec(header)?.[1]);
    expect(sent).toBeGreaterThanOrEqual(before);
    expect(sent).toBeLessThanOrEqual(after);
  });
});
