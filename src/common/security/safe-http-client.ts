/**
 * DNS-pinned "safe" HTTP client for outbound webhook delivery.
 *
 * `resolveSafeTarget` is the authoritative SSRF enforcement point (as
 * opposed to the DTO-time, I/O-free checks in `ip-range-guard.ts`): DNS
 * answers can change between webhook configuration and delivery, so every
 * delivery attempt must re-resolve the hostname and re-validate every
 * candidate address against the blocklist in `ip-range-guard.ts` before any
 * connection is made.
 *
 * The resolved, validated address is returned alongside the parsed `URL` so
 * that callers (see `safePost`, added in a later subtask) can pin the
 * actual TCP connection to that exact address -- rather than letting the
 * HTTP stack perform a second, unvalidated DNS lookup at connect time --
 * which is what closes the classic DNS-rebinding TOCTOU gap (validate one
 * IP, connect to a different one returned by a second lookup).
 */

import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage, RequestOptions } from 'node:http';
import {
  isBlockedHostnameLiteral,
  isBlockedIp,
  isLinkLocalOrMetadataIp,
} from './ip-range-guard.js';

/**
 * The generic, non-leaking message persisted to `WebhookDelivery.response`
 * (and surfaced to callers) whenever a delivery attempt is rejected by SSRF
 * policy. Deliberately does not include the resolved/rejected hostname or IP
 * address so that internal network topology is never written to the
 * database or logs via this path.
 */
const SSRF_BLOCKED_MESSAGE =
  'Delivery blocked: target address is not publicly routable';

/**
 * Escape hatch for deployments that legitimately deliver webhooks to hosts on
 * their own network -- a self-hosted install POSTing to an internal service,
 * or a test harness with a loopback receiver.
 *
 * Off unless `WEBHOOK_ALLOW_PRIVATE_TARGETS` is exactly `'true'`, so the
 * protection is the default and disabling it is a deliberate, auditable
 * choice. Read per call rather than at module load so it can be toggled in
 * tests without re-importing the module.
 *
 * Note this only relaxes *which addresses* are permitted. The protocol
 * allowlist, the redirect cap, and DNS pinning still apply, so a delivery can
 * never be redirected somewhere the operator did not point it. Link-local and
 * cloud instance-metadata addresses (`isLinkLocalOrMetadataIp`, e.g.
 * 169.254.169.254) stay refused even then: an internal receiver never needs
 * them, and they hand out the host's cloud credentials.
 */
export function privateTargetsAllowed(): boolean {
  return process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] === 'true';
}

/**
 * Thrown by `resolveSafeTarget`/`safePost` whenever a delivery target (or a
 * redirect hop) is rejected by SSRF policy -- as opposed to an ordinary
 * network/timeout/DNS failure, which is surfaced as a plain `Error`
 * (or whatever error type the underlying `node:http`/`node:https`/`node:dns`
 * APIs throw). Callers (see Phase 4's `deliverWebhook` / `deliverToWebhook`)
 * can use `error instanceof SsrfBlockedError` to distinguish "blocked by
 * policy" from a transient failure, while still handling both the same way
 * for delivery-retry bookkeeping purposes.
 *
 * The `message` is intentionally always the generic, non-leaking
 * `SSRF_BLOCKED_MESSAGE` regardless of *why* a particular target was
 * blocked (blocked literal, blocked DNS answer, blocked redirect target,
 * too many redirect hops, etc.), so that it is always safe to persist
 * directly to `WebhookDelivery.response` without risking an internal
 * hostname or IP address leaking into the database or logs.
 */
export class SsrfBlockedError extends Error {
  constructor(message: string = SSRF_BLOCKED_MESSAGE) {
    super(message);
    this.name = 'SsrfBlockedError';
    // Restore the prototype chain (needed when targeting ES5/compiling
    // classes that extend built-ins such as Error under some TS/CJS
    // configurations) so `instanceof SsrfBlockedError` keeps working.
    Object.setPrototypeOf(this, SsrfBlockedError.prototype);
  }
}

/** The result of successfully resolving and validating a delivery target. */
export interface SafeTarget {
  /** The parsed request URL (protocol/path/query all preserved as-is). */
  url: URL;
  /** The IP address validated under the caller's policy that the connection must use. */
  pinnedAddress: string;
  /** Address family of `pinnedAddress`. */
  family: 4 | 6;
}

/**
 * Parse and validate `rawUrl` as a safe outbound webhook delivery target:
 *
 *   1. Reject anything that isn't a syntactically valid absolute URL.
 *   2. Reject any protocol other than `http:`/`https:`.
 *   3. Reject hostnames that are known-unsafe *literals* (loopback aliases,
 *      numeric-encoded IPv4 literals, or IP literals in a blocked range) --
 *      see `isBlockedHostnameLiteral` -- without performing any DNS lookup.
 *   4. If the hostname is itself an IP literal (already validated in step
 *      3), use it directly as the pinned address; no DNS lookup is needed
 *      or performed.
 *   5. Otherwise, resolve the hostname via `dns.promises.lookup` (all
 *      addresses, not just the first) and reject if DNS resolution fails,
 *      returns no addresses, or every resolved candidate is blocked.
 *
 * Returns the first non-blocked resolved address. Throws `SsrfBlockedError`
 * (always with the generic, non-leaking `SSRF_BLOCKED_MESSAGE`) when the URL
 * itself, its protocol, or every resolved address is rejected by SSRF
 * policy. DNS resolution failures (a genuine network/lookup error, not a
 * policy decision) are surfaced as a plain `Error` instead, so callers can
 * still tell "blocked by policy" apart from "couldn't resolve at all".
 */
/** A host resolved and validated under the outbound-address policy. */
export interface SafeHost {
  /** The validated address the connection must use. */
  address: string;
  /** Address family of `address`. */
  family: 4 | 6;
}

/**
 * The outbound-address policy for a bare hostname or IP literal, shared by
 * `resolveSafeTarget` (URLs) and non-HTTP senders such as syslog audit
 * streams:
 *
 *   - by default, only publicly routable addresses (`isBlockedIp`), and
 *     known-unsafe hostname literals are refused without a DNS lookup;
 *   - with `WEBHOOK_ALLOW_PRIVATE_TARGETS=true`, private and loopback
 *     addresses are allowed too;
 *   - link-local and cloud-metadata addresses are refused in both cases.
 *
 * A name is resolved (all addresses) and the first acceptable one returned,
 * so the caller can connect to exactly that address. Throws
 * `SsrfBlockedError` (generic message) when nothing acceptable remains, and a
 * plain `Error` when DNS fails.
 */
export async function resolveSafeHost(
  rawHostname: string,
  allowPrivate: boolean = privateTargetsAllowed(),
): Promise<SafeHost> {
  // Accept a bracketed IPv6 literal as well as a bare one.
  const hostname = rawHostname.trim().replace(/^\[|\]$/g, '');
  if (!hostname) throw new SsrfBlockedError();

  if (!allowPrivate && isBlockedHostnameLiteral(hostname)) {
    throw new SsrfBlockedError();
  }

  const literalFamily = isIP(hostname);
  if (literalFamily === 4 || literalFamily === 6) {
    // Without the override this literal already passed isBlockedHostnameLiteral
    // (which defers IP literals to isBlockedIp); with it, only the
    // link-local/metadata ranges are still refused.
    if (isLinkLocalOrMetadataIp(hostname)) throw new SsrfBlockedError();
    return { address: hostname, family: literalFamily };
  }

  // A DNS lookup failure/empty result is a genuine network/resolution
  // problem, not an SSRF policy decision, so it's surfaced as a plain
  // `Error` rather than `SsrfBlockedError` -- neither message includes the
  // hostname, so nothing sensitive is leaked either way.
  let records: LookupAddress[];
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('Delivery blocked: DNS resolution failed');
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Delivery blocked: DNS resolution returned no addresses');
  }

  const safeRecord = records.find((record) =>
    allowPrivate
      ? !isLinkLocalOrMetadataIp(record.address)
      : !isBlockedIp(record.address),
  );
  if (!safeRecord) {
    throw new SsrfBlockedError();
  }

  return {
    address: safeRecord.address,
    family: safeRecord.family === 6 ? 6 : 4,
  };
}

/**
 * `allowPrivate` widens the address policy for this one call, as
 * `WEBHOOK_ALLOW_PRIVATE_TARGETS` does for all of them: for a URL the
 * operator configured explicitly (a self-hosted Pwned Passwords mirror).
 * Link-local and metadata addresses stay refused.
 */
export async function resolveSafeTarget(
  rawUrl: string,
  allowPrivate?: boolean,
): Promise<SafeTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    // Not a network/DNS failure -- the URL itself is rejected before any
    // I/O is attempted, so this is a policy decision from the caller's
    // perspective too.
    throw new SsrfBlockedError();
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfBlockedError();
  }

  // `URL#hostname` already strips the surrounding brackets from an IPv6
  // literal (e.g. "http://[::1]/" -> hostname "::1").
  const { address, family } = await resolveSafeHost(url.hostname, allowPrivate);
  return { url, pinnedAddress: address, family };
}

/** Default request timeout, matching the previous fetch-based implementations. */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Maximum number of redirect hops `safePost` will follow before giving up.
 * Matches the plan's explicit cap so a chain of redirects can't be used to
 * stall the retry loop or exhaust resources.
 */
const MAX_REDIRECT_HOPS = 3;

/** HTTP status codes treated as redirects that `safePost` will (re-validate and) follow. */
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

/** Result shape returned by `safePost`, matching the pre-existing `doHttpPost` return shape. */
export interface SafePostResult {
  statusCode: number;
  body: string;
}

/**
 * Internal variant of `SafePostResult` that additionally carries the
 * response headers, needed to read `Location` for redirect handling. Never
 * exposed outside this module -- `safePost`'s public return shape stays
 * `{ statusCode, body }` so existing callers (webhook delivery services)
 * don't need to change.
 */
interface PinnedRequestResult extends SafePostResult {
  headers: Record<string, string | string[] | undefined>;
}

export interface SafePostOptions {
  /** Request timeout in milliseconds. Defaults to 10s, matching the previous AbortController-based fetch timeout. */
  timeoutMs?: number;
  /**
   * Follow (re-validated) redirects, up to the hop cap. Default true. When
   * false, a redirect is refused with `SsrfBlockedError`, for deliveries that
   * must reach the configured URL only (like `fetch`'s `redirect: 'error'`).
   */
  followRedirects?: boolean;
}

function refuseRedirect(statusCode: number, options: SafePostOptions): void {
  if (
    options.followRedirects === false &&
    REDIRECT_STATUS_CODES.has(statusCode)
  ) {
    throw new SsrfBlockedError('Delivery blocked: redirects are not followed');
  }
}

/**
 * DNS-pinned, SSRF-safe replacement for `fetch(url, { method: 'POST', ... })`.
 *
 * Uses `node:http`/`node:https` directly (rather than the global `fetch`) so
 * that the TCP connection can be pinned to the exact IP address validated by
 * `resolveSafeTarget` above, via a custom `lookup` function passed to the
 * request options. This closes the classic DNS-rebinding TOCTOU gap: without
 * pinning, `fetch`/the HTTP stack would perform its own, unvalidated DNS
 * lookup at connect time, which could return a different (and unsafe)
 * address than the one that was just validated -- especially if the
 * attacker controls the DNS record and flips it between validation and
 * connection.
 *
 * `servername` (TLS SNI) and the `Host` header are left as the *original*
 * hostname (not the pinned IP), so certificate validation and
 * virtual-hosting on the receiver side keep working correctly -- only the
 * underlying TCP connection target is pinned, not the logical destination
 * identity.
 *
 * Redirects are **never** followed automatically by the underlying
 * `http`/`https` request (unlike `fetch`'s default `redirect: 'follow'`
 * behaviour). Instead, this function explicitly detects 3xx responses with a
 * `Location` header, resolves the location against the current URL, and runs
 * it back through `resolveSafeTarget` -- exactly like the original request --
 * *before* connecting to it. This prevents an initially-public URL from
 * bouncing the request to an internal address via a redirect, which would
 * otherwise completely bypass the SSRF checks above. Following is capped at
 * `MAX_REDIRECT_HOPS` hops.
 */
export async function safePost(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  options: SafePostOptions = {},
): Promise<SafePostResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let target = await resolveSafeTarget(rawUrl);

  for (let hop = 0; ; hop++) {
    const result = await sendPinnedRequest(target, body, headers, timeoutMs);
    refuseRedirect(result.statusCode, options);

    if (!REDIRECT_STATUS_CODES.has(result.statusCode)) {
      return { statusCode: result.statusCode, body: result.body };
    }

    const location = result.headers.location;
    const locationValue = Array.isArray(location) ? location[0] : location;
    if (!locationValue) {
      // 3xx with no Location header -- nothing to follow, hand it back as-is
      // (matches how the previous fetch-based implementation, and plain
      // fetch with redirect: 'manual', would surface it to the caller).
      return { statusCode: result.statusCode, body: result.body };
    }

    if (hop >= MAX_REDIRECT_HOPS) {
      // Not strictly an "address is unroutable" rejection, but still a
      // policy decision (not a network failure) and must stay generic for
      // the same persisted-message reasons, so it reuses SsrfBlockedError.
      throw new SsrfBlockedError('Delivery blocked: too many redirects');
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(locationValue, target.url);
    } catch {
      throw new SsrfBlockedError('Delivery blocked: invalid redirect location');
    }

    // Re-validate the redirect target exactly like the original URL --
    // literal-hostname check, then a fresh DNS lookup validated against the
    // blocklist -- before ever connecting to it.
    target = await resolveSafeTarget(nextUrl.toString());
  }
}

/** A response body larger than the caller's `maxBytes`. */
export class ResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Response is larger than ${maxBytes} bytes`);
    this.name = 'ResponseTooLargeError';
    Object.setPrototypeOf(this, ResponseTooLargeError.prototype);
  }
}

export interface SafeGetOptions extends SafePostOptions {
  /** Largest response body read; a larger one is refused. Default 1 MiB. */
  maxBytes?: number;
  /**
   * Also allow private and loopback addresses (see `resolveSafeTarget`),
   * for an operator-configured URL. Default: `WEBHOOK_ALLOW_PRIVATE_TARGETS`.
   */
  allowPrivateTargets?: boolean;
}

/**
 * The GET counterpart of {@link safePost}, with the same SSRF protections
 * (address validation, DNS pinning, re-validated redirects, a hop cap) and
 * a cap on the response size. Used to fetch SAML IdP metadata.
 */
export async function safeGet(
  rawUrl: string,
  headers: Record<string, string> = {},
  options: SafeGetOptions = {},
): Promise<SafePostResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const allowPrivate = options.allowPrivateTargets;
  let target = await resolveSafeTarget(rawUrl, allowPrivate);
  for (let hop = 0; ; hop++) {
    const result = await sendPinnedRequest(
      target,
      null,
      headers,
      timeoutMs,
      'GET',
      maxBytes,
    );
    refuseRedirect(result.statusCode, options);
    if (!REDIRECT_STATUS_CODES.has(result.statusCode)) {
      return { statusCode: result.statusCode, body: result.body };
    }
    const location = result.headers.location;
    const locationValue = Array.isArray(location) ? location[0] : location;
    if (!locationValue) {
      return { statusCode: result.statusCode, body: result.body };
    }
    if (hop >= MAX_REDIRECT_HOPS) {
      throw new SsrfBlockedError('Delivery blocked: too many redirects');
    }
    let nextUrl: URL;
    try {
      nextUrl = new URL(locationValue, target.url);
    } catch {
      throw new SsrfBlockedError('Delivery blocked: invalid redirect location');
    }
    target = await resolveSafeTarget(nextUrl.toString(), allowPrivate);
  }
}

/**
 * Send a single request (POST, or GET for safeGet) to `target.url`, with the TCP connection
 * pinned to `target.pinnedAddress`/`target.family` via a custom `lookup`
 * implementation that ignores whatever hostname Node would otherwise
 * resolve and always returns the pre-validated address instead.
 */
function sendPinnedRequest(
  target: SafeTarget,
  body: string | null,
  headers: Record<string, string>,
  timeoutMs: number,
  method: 'GET' | 'POST' = 'POST',
  maxBytes = Infinity,
  discardBody = false,
): Promise<PinnedRequestResult> {
  const { url, pinnedAddress, family } = target;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const isHttps = url.protocol === 'https:';
  const requestFn = isHttps ? httpsRequest : httpRequest;

  // Ignore the hostname argument entirely -- always hand back the address
  // that was already validated by resolveSafeTarget, so no second (and
  // therefore unvalidated / rebindable) DNS lookup ever happens at connect
  // time.
  const pinnedLookup: LookupFunction = (_hostname, _options, callback) => {
    callback(null, pinnedAddress, family);
  };

  return new Promise<PinnedRequestResult>((resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const requestOptions: RequestOptions = {
      protocol: url.protocol,
      hostname,
      port: url.port !== '' ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method,
      // Without a length Node sends the body chunked, which WSGI applications
      // (Django, Flask) and some gateways read as an empty body.
      headers:
        body === null
          ? headers
          : { ...headers, 'Content-Length': String(Buffer.byteLength(body)) },
      lookup: pinnedLookup,
      family,
      signal: controller.signal,
      // Logout delivery must use a fresh socket to the address just checked,
      // rather than borrowing a pooled connection created under another policy.
      ...(discardBody ? { agent: false as const } : {}),
      // Keep SNI/certificate validation and virtual-hosting tied to the
      // original hostname -- only the TCP connection target is pinned.
      ...(isHttps && isIP(hostname) === 0 ? { servername: hostname } : {}),
    };

    const req = requestFn(requestOptions, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let received = 0;
      res.on('data', (chunk: Buffer) => {
        if (discardBody) return;
        received += chunk.length;
        if (received > maxBytes) {
          clearTimeout(timer);
          req.destroy();
          reject(new ResponseTooLargeError(maxBytes));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        clearTimeout(timer);
        resolve({
          statusCode: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          headers: res.headers,
        });
      });
      res.on('error', (err: Error) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    req.on('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });

    if (body !== null) req.write(body);
    req.end();
  });
}

const LINK_LOCAL_BLOCKED_MESSAGE =
  'Delivery blocked: target is a link-local or cloud-metadata address';

/**
 * A lighter check than `resolveSafeTarget`, for admin-configured URLs that
 * may legitimately point at the operator's own network (back-channel
 * logout): private and loopback addresses are allowed, but a URL whose host
 * is, or resolves to, a link-local or cloud-metadata address
 * (`isLinkLocalOrMetadataIp`) is refused with `SsrfBlockedError`, as is any
 * scheme other than http(s). Every resolved address is checked, not only
 * the first. This check alone does not pin a caller's connection; logout
 * delivery uses `postBackchannelLogout` to validate and pin in one operation.
 */
export async function assertNotLinkLocalTarget(rawUrl: string): Promise<void> {
  await resolveBackchannelLogoutTarget(rawUrl);
}

async function resolveBackchannelLogoutTarget(
  rawUrl: string,
  allowLinkLocal = false,
): Promise<SafeTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError('Delivery blocked: not an http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfBlockedError('Delivery blocked: not an http(s) URL');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname) !== 0) {
    if (!allowLinkLocal && isLinkLocalOrMetadataIp(hostname))
      throw new SsrfBlockedError(LINK_LOCAL_BLOCKED_MESSAGE);
    return { url, pinnedAddress: hostname, family: isIP(hostname) as 4 | 6 };
  }
  let records: LookupAddress[];
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('Delivery blocked: DNS resolution failed');
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Delivery blocked: DNS resolution returned no addresses');
  }
  if (
    records.some(
      (record) =>
        isIP(record.address) === 0 ||
        (!allowLinkLocal && isLinkLocalOrMetadataIp(record.address)),
    )
  ) {
    throw new SsrfBlockedError(LINK_LOCAL_BLOCKED_MESSAGE);
  }
  const record = records[0];
  return {
    url,
    pinnedAddress: record.address,
    family: isIP(record.address) as 4 | 6,
  };
}

/**
 * POST a logout token to its registered URI with a DNS-pinned connection.
 * Private/loopback RPs are allowed. Link-local and metadata addresses require
 * the explicit BACKCHANNEL_LOGOUT_ALLOW_LINK_LOCAL override. Redirects are
 * returned without following them; response bodies are drained, never stored.
 */
export async function postBackchannelLogout(
  rawUrl: string,
  body: string,
  options: SafePostOptions = {},
): Promise<SafePostResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let target: SafeTarget;
  try {
    target = await Promise.race([
      resolveBackchannelLogoutTarget(
        rawUrl,
        process.env['BACKCHANNEL_LOGOUT_ALLOW_LINK_LOCAL'] === 'true',
      ),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error('Back-channel logout DNS resolution timed out')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const response = await sendPinnedRequest(
    target,
    body,
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    Math.max(1, deadline - Date.now()),
    'POST',
    0,
    true,
  );
  return { statusCode: response.statusCode, body: '' };
}
