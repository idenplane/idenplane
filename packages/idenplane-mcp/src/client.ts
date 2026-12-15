import { setTimeout } from 'node:timers/promises';
import { buildUrlWithQuery, extractErrorMessage, rawRequest, type RawResponse } from '@idenplane/http-internal';

const MAX_RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_WAIT_BUDGET_MS = 30_000;
const DEFAULT_RETRY_AFTER_MS = 2_000;

/** Configuration required to talk to an Idenplane admin API. */
export type ClientConfig = { serverUrl: string } & (
  | { adminToken: string }
  | { bearerToken: string }
);

/**
 * Reads and validates the `IDENPLANE_URL` and `IDENPLANE_ADMIN_TOKEN`
 * environment variables into a {@link ClientConfig}.
 *
 * @returns The resolved client configuration, with `serverUrl`'s trailing slash removed.
 * @throws {Error} If `IDENPLANE_URL` or `IDENPLANE_ADMIN_TOKEN` is not set.
 */
export function getConfig(): ClientConfig {
  const serverUrl = process.env['IDENPLANE_URL'];
  const adminToken = process.env['IDENPLANE_ADMIN_TOKEN'];

  if (!serverUrl) {
    throw new Error('IDENPLANE_URL environment variable is required');
  }
  if (!adminToken) {
    throw new Error('IDENPLANE_ADMIN_TOKEN environment variable is required');
  }

  return { serverUrl: serverUrl.replace(/\/$/, ''), adminToken };
}

/**
 * Thin HTTP client for the Idenplane admin API. Both credentials share the
 * same rate-limit budget and translation of non-ok responses into {@link ApiError}.
 */
export class IdenplaneClient {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  constructor(config: ClientConfig) {
    this.baseUrl = config.serverUrl;
    this.headers = {
      'Content-Type': 'application/json',
      ...('bearerToken' in config
        ? { Authorization: `Bearer ${config.bearerToken}` }
        : { 'x-admin-api-key': config.adminToken }),
    };
  }

  /**
   * Issues a `GET` request.
   *
   * @param path Admin API path, appended to the configured base URL.
   * @param query Optional query parameters; entries with an `undefined` value are omitted.
   * @returns The parsed JSON response body. Note: on a `204 No Content`
   *   response this resolves to `undefined` at runtime even though the
   *   return type is `Promise<T>` (the type does not reflect this case).
   * @throws {ApiError} If the response status is not ok.
   */
  async get<T>(path: string, query?: Record<string, string | undefined>): Promise<T> {
    return this.request<T>('GET', buildUrlWithQuery(this.baseUrl, path, query));
  }

  /**
   * Issues a `POST` request with a JSON-serialized body.
   *
   * @param path Admin API path, appended to the configured base URL.
   * @param body Optional request body, JSON-serialized.
   * @returns The parsed JSON response body. Note: on a `204 No Content`
   *   response this resolves to `undefined` at runtime even though the
   *   return type is `Promise<T>` (the type does not reflect this case).
   * @throws {ApiError} If the response status is not ok.
   */
  async post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('POST', buildUrlWithQuery(this.baseUrl, path), body);
  }

  /**
   * Issues a `PUT` request with a JSON-serialized body.
   *
   * @param path Admin API path, appended to the configured base URL.
   * @param body Optional request body, JSON-serialized.
   * @returns The parsed JSON response body. Note: on a `204 No Content`
   *   response this resolves to `undefined` at runtime even though the
   *   return type is `Promise<T>` (the type does not reflect this case).
   * @throws {ApiError} If the response status is not ok.
   */
  async put<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('PUT', buildUrlWithQuery(this.baseUrl, path), body);
  }

  /** Issues a `PATCH` request with a JSON-serialized body. */
  async patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PATCH', buildUrlWithQuery(this.baseUrl, path), body);
  }

  /**
   * Issues a `DELETE` request. Some admin endpoints (e.g. bulk role-mapping
   * removal) accept a JSON body on `DELETE`, so one can still be passed.
   *
   * @param path Admin API path, appended to the configured base URL.
   * @param body Optional request body, JSON-serialized.
   * @returns The parsed JSON response body, or `undefined` for a `204 No Content` response.
   * @throws {ApiError} If the response status is not ok.
   */
  async delete<T>(path: string, body?: unknown): Promise<T | undefined> {
    return this.request<T>('DELETE', buildUrlWithQuery(this.baseUrl, path), body);
  }

  private async send(method: string, url: string, body?: unknown): Promise<RawResponse> {
    if (!this.headers.Authorization) {
      return rawRequest({ method, url, headers: this.headers, body });
    }
    // The shared rawRequest has no timeout or redirect controls. Keep delegated
    // credentials on the configured API and bound each upstream attempt.
    const res = await fetch(url, {
      method,
      headers: this.headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const { status, ok, headers } = res;
    const token = this.headers.Authorization.slice('Bearer '.length);
    const statusText = res.statusText.replaceAll(token, '[redacted]');
    const text = await res.text();
    let json = null;
    try {
      // A diagnostic response must never reflect the bearer into tool output.
      json = JSON.parse(text.replaceAll(token, '[redacted]'));
    } catch {
      // Same behavior as rawRequest on empty or non-JSON responses.
    }
    return { status, statusText, ok, headers, json };
  }

  private async request<T>(method: string, url: string, body?: unknown): Promise<T> {
    let waitedMs = 0;
    for (let retries = 0; ; retries++) {
      const response = await this.send(method, url, body);

      if (response.status === 204) return undefined as T;
      if (response.ok) return response.json as T;
      if (response.status !== 429) {
        throw new ApiError(response.status, extractErrorMessage(response));
      }

      const retryAfter = response.headers.get('retry-after');
      const delayMs = retryAfter !== null && /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : DEFAULT_RETRY_AFTER_MS;
      if (retries >= MAX_RATE_LIMIT_RETRIES || waitedMs + delayMs > RATE_LIMIT_WAIT_BUDGET_MS) {
        throw new ApiError(429, "The admin key's rate limit was reached. Slow down and try again later.");
      }
      await setTimeout(delayMs);
      waitedMs += delayMs;
    }
  }
}

/** Thrown by {@link IdenplaneClient} when the admin API returns a non-ok HTTP status. */
export class ApiError extends Error {
  /**
   * @param status HTTP status code of the failed response.
   * @param message Human-readable error detail extracted from the response body
   *   (see `extractErrorMessage` in `@idenplane/http-internal`); combined with
   *   `status` into this error's `message` as `HTTP <status>: <message>`.
   */
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(`HTTP ${status}: ${message}`);
    this.name = 'ApiError';
  }
}

/**
 * Converts a caught error into a plain string suitable for an MCP tool's
 * error output. `ApiError` (and any other `Error`) yields its `message`
 * (an `ApiError` message is already formatted as `HTTP <status>: <detail>`);
 * anything else falls back to a generic message.
 *
 * @param err The value caught from a tool handler, of unknown type.
 * @returns A human-readable error string.
 */
export function toToolError(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message;
  }
  if (err instanceof Error) {
    const msg = err.message;
    return msg;
  }
  return 'An unexpected error occurred';
}
