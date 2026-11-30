import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { safeGet } from '../common/security/safe-http-client.js';

/** Have I Been Pwned's Pwned Passwords range API (no key needed). */
const RANGE_API = 'https://api.pwnedpasswords.com/range/';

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
      // refused: the answer must come from the API host itself.
      const res = await safeGet(
        `${RANGE_API}${prefix}`,
        { 'Add-Padding': 'true', 'User-Agent': 'Idenplane' },
        { timeoutMs: TIMEOUT_MS, followRedirects: false, maxBytes: 512 * 1024 },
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
