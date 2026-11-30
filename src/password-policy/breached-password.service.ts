import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { safeGet } from '../common/security/safe-http-client.js';

/** Have I Been Pwned's Pwned Passwords API (no key needed). */
export const DEFAULT_PWNED_PASSWORDS_API_URL = 'https://api.pwnedpasswords.com';

/** An unusable PWNED_PASSWORDS_API_URL; the server refuses to start. */
export class PwnedPasswordsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PwnedPasswordsConfigError';
  }
}

export interface PwnedPasswordsApi {
  /** Base URL; `/range/{prefix}` is appended. No trailing slash. */
  baseUrl: string;
  /**
   * Set by the operator (PWNED_PASSWORDS_API_URL), so trusted to be on a
   * private network: a self-hosted mirror usually is.
   */
  operatorConfigured: boolean;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * PWNED_PASSWORDS_API_URL: the base URL of the range API, for a self-hosted
 * mirror (for example one filled by haveibeenpwned's PwnedPasswordsDownloader
 * and served as `{base}/range/{prefix}`). https only; plain http only for a
 * mirror on the same host (localhost), since the hash prefixes and answers
 * would otherwise cross the network unencrypted. No credentials, query or
 * fragment. Unset or empty: the public API.
 */
export function loadPwnedPasswordsApi(
  env: NodeJS.ProcessEnv,
): PwnedPasswordsApi {
  const raw = env['PWNED_PASSWORDS_API_URL']?.trim();
  if (!raw) {
    return {
      baseUrl: DEFAULT_PWNED_PASSWORDS_API_URL,
      operatorConfigured: false,
    };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PwnedPasswordsConfigError(
      'PWNED_PASSWORDS_API_URL is not a valid URL',
    );
  }
  const https = url.protocol === 'https:';
  const localHttp =
    url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
  if (!https && !localHttp) {
    throw new PwnedPasswordsConfigError(
      'PWNED_PASSWORDS_API_URL must be an https URL (http only for localhost)',
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new PwnedPasswordsConfigError(
      'PWNED_PASSWORDS_API_URL must not contain credentials, a query or a fragment',
    );
  }
  return {
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
    operatorConfigured: true,
  };
}

/**
 * A password change waits for this lookup, so it is kept short. A slower
 * answer counts as unreachable (fail-open, below).
 */
const TIMEOUT_MS = 3000;

/**
 * Looks passwords up in the Pwned Passwords breach corpus with its
 * k-anonymity model: only the first 5 hex characters of the password's
 * SHA-1 are sent, the service answers with every hash suffix in that range
 * (several hundred), and the match is done here. Neither the password nor
 * its full hash leaves the server, and neither is ever logged.
 *
 * `Add-Padding: true` makes the service pad each answer with fake entries
 * (count 0) to a similar size, so the response length does not tell an
 * observer of the TLS stream which range was asked for.
 */
@Injectable()
export class BreachedPasswordService {
  private readonly logger = new Logger(BreachedPasswordService.name);
  // Checked at startup (main.ts), so it does not throw here.
  private readonly api = loadPwnedPasswordsApi(process.env);

  /**
   * How many times `password` appears in the corpus (0 if never), or `null`
   * when the service could not be asked.
   */
  async breachCount(password: string): Promise<number | null> {
    const hash = createHash('sha1')
      .update(password, 'utf8')
      .digest('hex')
      .toUpperCase();
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);

    try {
      // safeGet: the SSRF-safe client (pinned DNS, size cap). Redirects are
      // refused: the answer must come from the API host itself. A mirror
      // the operator configured may be on a private network, so private and
      // loopback addresses are allowed for it (link-local and cloud metadata
      // never are); the public default keeps the strict policy.
      const res = await safeGet(
        `${this.api.baseUrl}/range/${prefix}`,
        { 'Add-Padding': 'true', 'User-Agent': 'Idenplane' },
        {
          timeoutMs: TIMEOUT_MS,
          followRedirects: false,
          maxBytes: 512 * 1024,
          allowPrivateTargets: this.api.operatorConfigured,
        },
      );
      if (res.statusCode !== 200) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      // Lines of "SUFFIX:COUNT". Padding entries have a count of 0, so a
      // real hash that collides with one is still not reported breached.
      for (const line of res.body.split('\n')) {
        const [lineSuffix, count] = line.trim().split(':');
        if (lineSuffix === suffix) return parseInt(count, 10) || 0;
      }
      return 0;
    } catch (err) {
      // The message is about the connection (DNS, timeout, status), never
      // the hash or its prefix.
      this.logger.warn(
        `Pwned Passwords lookup failed; the password was accepted without the breached-password check: ${(err as Error).message}`,
      );
      return null;
    }
  }
}
