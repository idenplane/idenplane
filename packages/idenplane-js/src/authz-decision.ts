/**
 * The authorization decision API (`POST /realms/{realm}/authz/decision`),
 * for backends: ask whether the user whose access token the application
 * holds may do an action on a resource. The server builds the subject from
 * the user (roles, groups, attributes, organizations and the token's claims)
 * and answers PERMIT, DENY or NOT_APPLICABLE (no policy matched).
 *
 * @example
 * ```typescript
 * import { requestAuthorizationDecision } from 'idenplane-sdk/server';
 *
 * const { decision } = await requestAuthorizationDecision(
 *   {
 *     issuerUrl: 'https://idp.example.com',
 *     realm: 'my-realm',
 *     clientId: 'orders-api',
 *     clientSecret: process.env.ORDERS_API_SECRET!,
 *   },
 *   accessToken,
 *   { action: 'approve', resource: { type: 'order', id: '42' } },
 * );
 * if (decision !== 'PERMIT') return res.status(403).end();
 * ```
 */

/** What a decision says: PERMIT, DENY, or NOT_APPLICABLE when no policy matched. */
export type AuthorizationDecisionValue = 'PERMIT' | 'DENY' | 'NOT_APPLICABLE';

/** The answer to one question: the decision and the ids of the policies that made it. */
export interface AuthorizationDecision {
  decision: AuthorizationDecisionValue;
  policies: string[];
}

/** The resource asked about. Policies read it as `resource.*`. */
export interface AuthorizationResource {
  type?: string;
  id?: string;
  ownerId?: string;
  attributes?: Record<string, unknown>;
}

/** The circumstances of the access. Policies read it as `environment.*`. */
export interface AuthorizationEnvironment {
  /** The end user's IP address, as the application saw it. */
  ip?: string;
  /** ISO 8601 time of the access; the server's clock when absent. */
  time?: string;
  attributes?: Record<string, unknown>;
}

/** One question: an action, optionally on a resource and in an environment. */
export interface AuthorizationQuestion {
  action: string;
  resource?: AuthorizationResource;
  environment?: AuthorizationEnvironment;
}

/** Where the decision endpoint is and how the application authenticates to it. */
export interface AuthorizationDecisionConfig {
  /** Idenplane server base URL (e.g. 'https://idp.example.com'). */
  issuerUrl: string;
  /** Realm name. */
  realm: string;
  /** The calling application's client ID (a confidential client). */
  clientId: string;
  /** Its client secret, sent with HTTP Basic (client_secret_basic). */
  clientSecret?: string;
  /**
   * A signed client assertion (private_key_jwt), instead of a secret. Build
   * a fresh one per request: the server accepts each assertion once.
   */
  clientAssertion?: string;
  /** Custom fetch (tests, or a fetch with a mutual-TLS agent). */
  fetch?: typeof fetch;
}

/**
 * The decision endpoint refused the request: `status` is the HTTP status,
 * `error` the OAuth error code (`invalid_client`, `invalid_token`,
 * `invalid_request`, ...) when the server sent one.
 */
export class AuthorizationDecisionError extends Error {
  readonly status: number;
  readonly error?: string;

  constructor(status: number, error?: string, description?: string) {
    super(
      `Authorization decision request failed (${status}${error ? ` ${error}` : ''})` +
        (description ? `: ${description}` : ''),
    );
    this.name = 'AuthorizationDecisionError';
    this.status = status;
    this.error = error;
  }
}

/** The most questions one batch may carry (the server's limit). */
export const MAX_AUTHORIZATION_BATCH = 50;

function trimSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

/** RFC 6749 §2.3.1: form-encode the credentials before Basic. */
function basic(clientId: string, secret: string): string {
  const encode = (s: string) => encodeURIComponent(s).replace(/%20/g, '+');
  const raw = `${encode(clientId)}:${encode(secret)}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

async function post(
  config: AuthorizationDecisionConfig,
  body: Record<string, unknown>,
): Promise<unknown> {
  if (!config.clientId) {
    throw new Error('requestAuthorizationDecision: clientId is required');
  }
  if (!config.clientSecret && !config.clientAssertion) {
    throw new Error(
      'requestAuthorizationDecision: clientSecret or clientAssertion is required (public clients cannot ask for decisions)',
    );
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const payload: Record<string, unknown> = { ...body };
  if (config.clientAssertion) {
    payload['client_id'] = config.clientId;
    payload['client_assertion_type'] =
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
    payload['client_assertion'] = config.clientAssertion;
  } else {
    headers['Authorization'] = basic(config.clientId, config.clientSecret!);
  }

  const url = `${trimSlashes(config.issuerUrl)}/realms/${encodeURIComponent(config.realm)}/authz/decision`;
  const doFetch = config.fetch ?? fetch;
  const response = await doFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  if (!response.ok) {
    const err = (json ?? {}) as Record<string, unknown>;
    throw new AuthorizationDecisionError(
      response.status,
      typeof err['error'] === 'string' ? err['error'] : undefined,
      typeof err['error_description'] === 'string'
        ? err['error_description']
        : undefined,
    );
  }
  return json;
}

function toDecision(value: unknown, status: number): AuthorizationDecision {
  const v = (value ?? {}) as Record<string, unknown>;
  const decision = v['decision'];
  if (
    decision !== 'PERMIT' &&
    decision !== 'DENY' &&
    decision !== 'NOT_APPLICABLE'
  ) {
    throw new AuthorizationDecisionError(
      status,
      undefined,
      'unexpected answer from the decision endpoint',
    );
  }
  const policies = Array.isArray(v['policies'])
    ? (v['policies'] as unknown[]).filter(
        (p): p is string => typeof p === 'string',
      )
    : [];
  return { decision, policies };
}

/**
 * Asks the realm's policies whether the user of `subjectToken` (an access
 * token issued to, or meant for, the calling client) may do `question`.
 *
 * Throws {@link AuthorizationDecisionError} when the server refuses the
 * request (bad client credentials, an inactive or foreign token, ...).
 * NOT_APPLICABLE means no policy matched: treat it as a refusal unless your
 * application allows by default.
 */
export async function requestAuthorizationDecision(
  config: AuthorizationDecisionConfig,
  subjectToken: string,
  question: AuthorizationQuestion,
): Promise<AuthorizationDecision> {
  if (!question?.action) {
    throw new Error('requestAuthorizationDecision: action is required');
  }
  const answer = await post(config, {
    subject_token: subjectToken,
    action: question.action,
    ...(question.resource ? { resource: question.resource } : {}),
    ...(question.environment ? { environment: question.environment } : {}),
  });
  return toDecision(answer, 200);
}

/**
 * Several questions about the same user in one request (at most
 * {@link MAX_AUTHORIZATION_BATCH}), answered in order.
 */
export async function requestAuthorizationDecisions(
  config: AuthorizationDecisionConfig,
  subjectToken: string,
  questions: AuthorizationQuestion[],
): Promise<AuthorizationDecision[]> {
  if (questions.length === 0) return [];
  if (questions.length > MAX_AUTHORIZATION_BATCH) {
    throw new Error(
      `requestAuthorizationDecisions: at most ${MAX_AUTHORIZATION_BATCH} questions per request`,
    );
  }
  const answer = (await post(config, {
    subject_token: subjectToken,
    requests: questions,
  })) as { results?: unknown } | null;
  const results = answer?.results;
  if (!Array.isArray(results) || results.length !== questions.length) {
    throw new AuthorizationDecisionError(
      200,
      undefined,
      'unexpected answer from the decision endpoint',
    );
  }
  return results.map((r) => toDecision(r, 200));
}
