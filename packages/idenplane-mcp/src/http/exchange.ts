import { decodeJwt } from 'jose';
import type { HttpConfig } from './config.js';

const ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token';

/** A refusal requires fresh authorization. Other failures are upstream errors. */
export async function exchange(config: HttpConfig, subject: string) {
  // RFC 6749 §2.3.1 encodes each credential before joining them with ':'.
  const credentials = `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`;
  const response = await fetch(`${config.serverUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Basic ${Buffer.from(credentials).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: ACCESS_TOKEN,
      subject_token: subject,
      audience: config.audience,
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 400 || response.status === 401) return undefined;
    throw new Error('Token exchange failed');
  }

  const { access_token: token } = await response.json() as { access_token?: unknown };
  if (typeof token !== 'string' || token === subject) throw new Error('Invalid exchange response');
  // Only use this claim to shorten cache lifetime. The admin API authenticates
  // the exchanged JWT and supplies its effective permissions.
  const { exp } = decodeJwt(token);
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= Date.now()) {
    throw new Error('Invalid exchange expiry');
  }
  return { token, exp };
}
