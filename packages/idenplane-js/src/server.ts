/**
 * Server-side utilities for Idenplane token validation.
 *
 * Provides:
 * - `verifyToken` — verify a JWT using JWKS
 * - `createIdenplaneMiddleware` — Express middleware
 * - `createIdenplaneGuard` — NestJS guard factory
 * - `getServerSideAuth` — Next.js getServerSideProps helper
 * - `createNextMiddleware` — Next.js middleware helper
 *
 * @example
 * ```typescript
 * import { createIdenplaneMiddleware } from 'idenplane-sdk/server';
 *
 * app.use('/api', createIdenplaneMiddleware({
 *   issuerUrl: 'http://localhost:3000',
 *   realm: 'my-realm',
 *   audience: 'my-spa', // client ID(s) whose tokens this API accepts
 * }));
 * ```
 */

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { extractBearerToken, getRolesFromToken } from './token.js';

import {
  assertCertificateBinding,
  type CertificateBindingOptions,
} from './certificate-binding.js';

export { extractBearerToken, getRolesFromToken } from './token.js';
export {
  computeX5tS256,
  CertificateBindingError,
  type CertificateBindingOptions,
} from './certificate-binding.js';
export {
  requestAuthorizationDecision,
  requestAuthorizationDecisions,
  AuthorizationDecisionError,
  MAX_AUTHORIZATION_BATCH,
  type AuthorizationDecision,
  type AuthorizationDecisionConfig,
  type AuthorizationDecisionValue,
  type AuthorizationEnvironment,
  type AuthorizationQuestion,
  type AuthorizationResource,
} from './authz-decision.js';

export interface IdenplaneServerConfig {
  /** Idenplane server base URL (e.g., 'http://localhost:3000') */
  issuerUrl: string;
  /** Realm name */
  realm: string;
  /**
   * The audience, or audiences, this API accepts. Required.
   *
   * An Idenplane access token's `aud` is the `client_id` of the client that
   * requested it (for example your SPA's client ID), so list the client IDs
   * whose tokens this API should honour. A token whose `aud` contains none of
   * them is rejected. Admin impersonation tokens carry the realm name as
   * `aud`; add it here if this API should accept them.
   *
   * Without this check, any access token the realm issued to any client (a
   * different application in the same realm, a test tool, a third-party
   * integration) would be accepted by this API.
   */
  audience: string | string[];
  /** Optional: required roles to access (realm roles) */
  requiredRoles?: string[];
  /** Optional: custom claim to extract roles from (default: 'realm_access.roles') */
  rolesClaimPath?: string;
}

export interface IdenplaneTokenPayload extends JWTPayload {
  preferred_username?: string;
  email?: string;
  name?: string;
  realm_access?: { roles: string[] };
  resource_access?: Record<string, { roles: string[] }>;
  /** RFC 8705 §3.1: the client certificate a bound token is tied to. */
  cnf?: { 'x5t#S256'?: string };
}

// Cache JWKS instances per issuer with a TTL to support key rotation
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const jwksCache = new Map<
  string,
  { jwks: ReturnType<typeof createRemoteJWKSet>; cachedAt: number }
>();

function getJWKS(issuerUrl: string, realm: string) {
  const url = `${issuerUrl}/realms/${realm}/protocol/openid-connect/certs`;
  const cached = jwksCache.get(url);
  if (!cached || Date.now() - cached.cachedAt > JWKS_CACHE_TTL_MS) {
    jwksCache.set(url, {
      jwks: createRemoteJWKSet(new URL(url)),
      cachedAt: Date.now(),
    });
  }
  return jwksCache.get(url)!.jwks;
}

/**
 * Verify an Idenplane JWT access token and return the decoded payload.
 *
 * A certificate-bound token (RFC 8705, `cnf.x5t#S256`) is accepted only when
 * `options` names the client certificate the request presented, by
 * `certificateThumbprint` or DER `certificate`, and it matches. A bound token
 * verified without one is rejected with {@link CertificateBindingError}.
 * Unbound tokens are unaffected.
 *
 * @example
 * ```typescript
 * // Behind mutual TLS (Node https server with requestCert: true)
 * const der = req.socket.getPeerX509Certificate()?.raw;
 * const payload = await verifyToken(token, config, { certificate: der });
 * ```
 */
/** `https://idp/` -> `https://idp`, in linear time (no backtracking regex). */
function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

export async function verifyToken(
  token: string,
  config: IdenplaneServerConfig,
  options: VerifyTokenOptions = {},
): Promise<IdenplaneTokenPayload> {
  const audience = assertServerConfig(config);
  const issuerUrl = stripTrailingSlashes(config.issuerUrl);
  const JWKS = getJWKS(issuerUrl, config.realm);
  const issuer = `${issuerUrl}/realms/${config.realm}`;

  const { payload } = await jwtVerify(token, JWKS, {
    issuer,
    audience,
    algorithms: ASYMMETRIC_ALGORITHMS,
    requiredClaims: ['iss', 'aud', 'sub', 'exp'],
  });
  // The realm signs ID tokens (`typ: "ID"`), logout tokens and, in the master
  // realm, admin tokens with the same key as access tokens, so a valid
  // signature alone does not make a JWT an access token (RFC 8725 §3.11).
  if (payload['typ'] !== ACCESS_TOKEN_TYP) {
    throw new InvalidTokenTypeError(payload['typ']);
  }
  await assertCertificateBinding(payload as Record<string, unknown>, options);
  return payload as IdenplaneTokenPayload;
}

/** The `typ` claim of every access token Idenplane issues. */
export const ACCESS_TOKEN_TYP = 'Bearer';

/**
 * Asymmetric JWS algorithms only: `none` and the HMAC family are never
 * accepted, whatever the token header says.
 */
const ASYMMETRIC_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
];

/**
 * Thrown by {@link verifyToken} when a correctly signed JWT is not an access
 * token, for example an ID token (`typ: "ID"`), a logout token or an admin
 * token. Answer it like any invalid token: `401`.
 */
export class InvalidTokenTypeError extends Error {
  readonly code = 'invalid_token';
  constructor(readonly typ: unknown) {
    super(
      `Idenplane: expected an access token (typ "${ACCESS_TOKEN_TYP}"), got typ ${JSON.stringify(typ ?? null)}`,
    );
    this.name = 'InvalidTokenTypeError';
  }
}

/**
 * Validate the parts of the configuration the verification depends on and
 * return the audience list. Throws a configuration error (not a token error),
 * so a missing `audience` fails loudly instead of silently accepting tokens
 * issued to any client of the realm.
 */
function assertServerConfig(config: IdenplaneServerConfig): string[] {
  if (!config || typeof config.issuerUrl !== 'string' || !config.issuerUrl) {
    throw new TypeError('Idenplane: `issuerUrl` is required');
  }
  if (typeof config.realm !== 'string' || !config.realm) {
    throw new TypeError('Idenplane: `realm` is required');
  }
  const raw = (config as { audience?: unknown }).audience;
  const list = Array.isArray(raw) ? raw : [raw];
  if (
    list.length === 0 ||
    !list.every((a) => typeof a === 'string' && a.length > 0)
  ) {
    throw new TypeError(
      'Idenplane: `audience` is required: the client ID (or IDs) whose access tokens this API accepts',
    );
  }
  return list as string[];
}

/** Options of {@link verifyToken}. */
export type VerifyTokenOptions = CertificateBindingOptions;

/**
 * Check if a token payload has the required realm roles.
 */
export function hasRealmRoles(
  payload: IdenplaneTokenPayload,
  requiredRoles: string[],
): boolean {
  const userRoles = getRolesFromToken(payload);
  return requiredRoles.every((role) => userRoles.includes(role));
}

/**
 * Check if a token payload has the required client roles.
 */
export function hasClientRoles(
  payload: IdenplaneTokenPayload,
  clientId: string,
  requiredRoles: string[],
): boolean {
  const userRoles = getRolesFromToken(payload, clientId);
  return requiredRoles.every((role) => userRoles.includes(role));
}

// ─── Express Middleware ────────────────────────────────────

export interface IdenplaneRequest {
  user?: IdenplaneTokenPayload;
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Create an Express middleware that validates Idenplane JWT access tokens.
 *
 * @example
 * ```typescript
 * import express from 'express';
 * import { createIdenplaneMiddleware } from 'idenplane-sdk/server';
 *
 * const app = express();
 * const idenplane = createIdenplaneMiddleware({
 *   issuerUrl: 'http://localhost:3000',
 *   realm: 'my-realm',
 *   audience: 'my-spa', // client ID(s) whose tokens this API accepts
 * });
 *
 * app.get('/api/profile', idenplane, (req, res) => {
 *   res.json(req.user);
 * });
 * ```
 */
export function createIdenplaneMiddleware(config: IdenplaneServerConfig) {
  assertServerConfig(config);
  return async (
    req: IdenplaneRequest,
    res: { status: (code: number) => { json: (body: unknown) => void } },
    next: () => void,
  ) => {
    const authHeader =
      req.headers['authorization'] ?? req.headers['Authorization'];
    const token = extractBearerToken(authHeader);

    if (!token) {
      return res
        .status(401)
        .json({ error: 'unauthorized', message: 'Missing Bearer token' });
    }

    try {
      const payload = await verifyToken(token, config);

      if (config.requiredRoles?.length) {
        if (!hasRealmRoles(payload, config.requiredRoles)) {
          return res
            .status(403)
            .json({ error: 'forbidden', message: 'Insufficient roles' });
        }
      }

      req.user = payload;
      next();
    } catch {
      return res
        .status(401)
        .json({ error: 'unauthorized', message: 'Invalid or expired token' });
    }
  };
}

// ─── NestJS Guard ─────────────────────────────────────────

/**
 * Lightweight HttpException-compatible error that NestJS exception filters
 * recognize without requiring @nestjs/common as a dependency.
 */
class HttpError extends Error {
  constructor(
    private readonly response: string | object,
    private readonly statusCode: number,
  ) {
    super(typeof response === 'string' ? response : JSON.stringify(response));
  }
  getStatus() {
    return this.statusCode;
  }
  getResponse() {
    return this.response;
  }
}

/**
 * NestJS-compatible guard factory for Idenplane token validation.
 *
 * @example
 * ```typescript
 * import { createIdenplaneGuard } from 'idenplane-sdk/server';
 *
 * const IdenplaneGuard = createIdenplaneGuard({
 *   issuerUrl: 'http://localhost:3000',
 *   realm: 'my-realm',
 *   audience: 'my-spa', // client ID(s) whose tokens this API accepts
 * });
 *
 * @Controller('api')
 * export class AppController {
 *   @Get('profile')
 *   @UseGuards(IdenplaneGuard)
 *   getProfile(@Req() req) {
 *     return req.user;
 *   }
 * }
 * ```
 */
export function createIdenplaneGuard(config: IdenplaneServerConfig) {
  assertServerConfig(config);
  return class IdenplaneGuard {
    async canActivate(context: {
      switchToHttp: () => { getRequest: () => IdenplaneRequest };
    }): Promise<boolean> {
      const request = context.switchToHttp().getRequest();
      const authHeader =
        request.headers['authorization'] ?? request.headers['Authorization'];
      const token = extractBearerToken(authHeader);

      if (!token) {
        throw new HttpError(
          {
            statusCode: 401,
            message: 'Missing Bearer token',
            error: 'Unauthorized',
          },
          401,
        );
      }

      try {
        const payload = await verifyToken(token, config);

        if (config.requiredRoles?.length) {
          if (!hasRealmRoles(payload, config.requiredRoles)) {
            throw new HttpError(
              {
                statusCode: 403,
                message: 'Insufficient roles',
                error: 'Forbidden',
              },
              403,
            );
          }
        }

        request.user = payload;
        return true;
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(
          {
            statusCode: 401,
            message: 'Invalid or expired token',
            error: 'Unauthorized',
          },
          401,
        );
      }
    }
  };
}

// ─── Next.js Helpers ──────────────────────────────────────

export interface NextRequest {
  headers: {
    get(name: string): string | null;
    [key: string]: unknown;
  };
  cookies?: {
    get(name: string): { value: string } | undefined;
    [key: string]: unknown;
  };
  url?: string;
  nextUrl?: { pathname: string; [key: string]: unknown };
}

export interface ServerSideAuthResult {
  /** The verified token payload, or null if not authenticated */
  user: IdenplaneTokenPayload | null;
  /** The raw access token string, or null if not present/invalid */
  accessToken: string | null;
  /** Whether the user is authenticated */
  isAuthenticated: boolean;
}

/**
 * Helper for Next.js API routes and getServerSideProps.
 * Validates the Bearer token from the request and returns auth info.
 *
 * @example
 * ```typescript
 * // pages/api/profile.ts
 * import { getServerSideAuth } from 'idenplane-sdk/server';
 *
 * export default async function handler(req, res) {
 *   const { user, isAuthenticated } = await getServerSideAuth(req, {
 *     issuerUrl: 'http://localhost:3000',
 *     realm: 'my-realm',
 *     audience: 'my-spa', // client ID(s) whose tokens this API accepts
 *   });
 *
 *   if (!isAuthenticated) {
 *     return res.status(401).json({ error: 'Unauthorized' });
 *   }
 *
 *   res.json({ user });
 * }
 * ```
 *
 * Also works in getServerSideProps:
 * ```typescript
 * export const getServerSideProps = async ({ req }) => {
 *   const { user, isAuthenticated } = await getServerSideAuth(req, config);
 *   if (!isAuthenticated) {
 *     return { redirect: { destination: '/login', permanent: false } };
 *   }
 *   return { props: { user } };
 * };
 * ```
 */
export async function getServerSideAuth(
  req: { headers: Record<string, string | string[] | undefined> },
  config: IdenplaneServerConfig,
): Promise<ServerSideAuthResult> {
  assertServerConfig(config);
  const authHeader =
    req.headers['authorization'] ?? req.headers['Authorization'];
  const token = extractBearerToken(authHeader);

  if (!token) {
    return { user: null, accessToken: null, isAuthenticated: false };
  }

  try {
    const user = await verifyToken(token, config);
    return { user, accessToken: token, isAuthenticated: true };
  } catch {
    return { user: null, accessToken: token, isAuthenticated: false };
  }
}

/**
 * Next.js App Router / Edge middleware helper.
 * Returns the verified user payload from the request, or null.
 *
 * Reads the Bearer token from the Authorization header.
 * Designed for use in Next.js middleware (middleware.ts).
 *
 * @example
 * ```typescript
 * // middleware.ts
 * import { NextResponse } from 'next/server';
 * import { createNextMiddleware } from 'idenplane-sdk/server';
 *
 * const authMiddleware = createNextMiddleware({
 *   issuerUrl: 'http://localhost:3000',
 *   realm: 'my-realm',
 *   audience: 'my-spa', // client ID(s) whose tokens this API accepts
 *   protectedPaths: ['/dashboard', '/api/protected'],
 *   loginPath: '/login',
 * });
 *
 * export default authMiddleware;
 *
 * export const config = {
 *   matcher: ['/((?!_next|public).*)'],
 * };
 * ```
 */
export interface NextMiddlewareConfig extends IdenplaneServerConfig {
  /** Path prefixes that require authentication */
  protectedPaths?: string[];
  /** Path to redirect unauthenticated users to */
  loginPath?: string;
  /** Path to redirect users with insufficient roles to */
  forbiddenPath?: string;
}

export function createNextMiddleware(middlewareConfig: NextMiddlewareConfig) {
  assertServerConfig(middlewareConfig);
  return async function authMiddleware(request: NextRequest) {
    const {
      protectedPaths = [],
      loginPath = '/login',
      forbiddenPath,
    } = middlewareConfig;
    const pathname = request.nextUrl?.pathname ?? request.url ?? '/';

    // Only protect specified paths
    const isProtected = protectedPaths.some((path) =>
      pathname.startsWith(path),
    );
    if (!isProtected) return null; // Let Next.js continue

    const token = extractBearerToken(request.headers.get('authorization'));

    if (!token) {
      // Return redirect info — the caller uses NextResponse.redirect
      return { redirect: loginPath, reason: 'unauthenticated' };
    }

    try {
      const payload = await verifyToken(token, middlewareConfig);

      if (middlewareConfig.requiredRoles?.length) {
        if (!hasRealmRoles(payload, middlewareConfig.requiredRoles)) {
          return {
            redirect: forbiddenPath ?? loginPath,
            reason: 'forbidden',
            user: payload,
          };
        }
      }

      return { user: payload, reason: 'authorized' };
    } catch {
      return { redirect: loginPath, reason: 'invalid_token' };
    }
  };
}
