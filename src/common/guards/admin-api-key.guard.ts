import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'crypto';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { REQUIRE_ADMIN_AUTH_KEY } from '../decorators/require-admin-auth.decorator.js';
import { AdminAuthService } from '../../admin-auth/admin-auth.service.js';
import { RateLimitService } from '../../rate-limit/rate-limit.service.js';
import type { RateLimitResult } from '../../rate-limit/rate-limit.dto.js';
import { resolveClientIp } from '../utils/proxy-ip.util.js';
import { CertificateBindingError } from '../../mtls/certificate-binding.js';
import {
  AdminApiKeysService,
  SCOPED_KEY_PREFIX,
  type KeyAuthentication,
} from '../../admin-api-keys/admin-api-keys.service.js';
import type { AuthenticatedAdmin } from '../../admin-rbac/admin-principal.service.js';
import { DelegatedAdminService } from '../../admin-auth/delegated-admin.service.js';
import { DpopTokenError } from '../../dpop/dpop-binding.js';

/** Reads metadata from a handler or class; nothing for anything else. */
function metadataOf(key: string, target: unknown): unknown {
  return typeof target === 'function' || (typeof target === 'object' && target)
    ? Reflect.getMetadata(key, target)
    : undefined;
}

/** `admin` or `admin/...`, ignoring leading slashes and case. */
export function isAdminPath(path: string): boolean {
  let start = 0;
  while (path[start] === '/') start += 1;
  const normalized = path.slice(start).toLowerCase();
  return normalized === 'admin' || normalized.startsWith('admin/');
}

/**
 * Whether a request to this handler needs admin credentials. Fails closed:
 * any one of these is enough. AdminApiKeyGuard (authentication) and
 * AdminAuthorizationGuard (authorization) both use this one function, so
 * they always agree on which routes are admin routes.
 *
 * 1. The request path, in lower case, is `/admin` or under `/admin/`.
 *    Express matches routes case-insensitively, so `/ADMIN/realms`
 *    reaches the `/admin/realms` handler with `request.path` unchanged.
 * 2. The matched controller is declared under `admin` — whatever form the
 *    URL took, the handler that runs is an admin handler.
 * 3. The handler or controller has `@RequireAdminAuth()`.
 * 4. The handler or controller names AdminApiKeyGuard in `@UseGuards(...)`:
 *    an explicit `@UseGuards(AdminApiKeyGuard)` always means admin auth,
 *    whatever the path (it used to do nothing off `/admin`).
 *
 * `@Public()` is checked before this and still wins.
 */
export function adminAuthenticationRequired(
  handler: unknown,
  controller: unknown,
  path: string,
  reflector: Reflector,
): boolean {
  // 1. The URL.
  if (isAdminPath(path)) return true;

  // 2. The controller's declared path (a string or an array of them).
  const declared = metadataOf(PATH_METADATA, controller);
  const paths = Array.isArray(declared) ? declared : [declared];
  if (paths.some((p) => typeof p === 'string' && isAdminPath(p))) {
    return true;
  }

  // 3. @RequireAdminAuth().
  if (
    reflector.getAllAndOverride<boolean>(REQUIRE_ADMIN_AUTH_KEY, [
      handler as never,
      controller as never,
    ]) === true
  ) {
    return true;
  }

  // 4. An explicit @UseGuards(AdminApiKeyGuard), as the class or an instance.
  for (const target of [handler, controller]) {
    const guards = metadataOf(GUARDS_METADATA, target);
    if (
      Array.isArray(guards) &&
      guards.some(
        (g: unknown) =>
          g === AdminApiKeyGuard ||
          g instanceof AdminApiKeyGuard ||
          (typeof g === 'function' && g.prototype instanceof AdminApiKeyGuard),
      )
    ) {
      return true;
    }
  }

  return false;
}

@Injectable()
export class AdminApiKeyGuard implements CanActivate {
  /** See {@link adminAuthenticationRequired}. */
  private mustEnforce(context: ExecutionContext, request: Request): boolean {
    return adminAuthenticationRequired(
      context.getHandler(),
      context.getClass(),
      request.path ?? '',
      this.reflector,
    );
  }

  constructor(
    private readonly configService: ConfigService,
    private readonly reflector: Reflector,
    private readonly adminAuthService: AdminAuthService,
    private readonly rateLimitService: RateLimitService,
    // Optional so that test modules without it keep compiling; without it,
    // every scoped key is refused.
    @Optional() private readonly scopedKeys?: AdminApiKeysService,
    @Optional() private readonly delegatedAdmins?: DelegatedAdminService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();

    if (!this.mustEnforce(context, request)) {
      return true;
    }

    type AdminRequest = Request & {
      adminUser?: AuthenticatedAdmin;
    };
    const adminReq = request as AdminRequest;

    // Try Bearer token (admin JWT) first
    const authHeader = request.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
      // A controller can run this guard again after authorization. Keep the
      // delegated user's live roles and the credential we just authorized.
      if (adminReq.adminUser?.delegated) return true;
      const token = authHeader.slice(7);
      try {
        const adminUser = await this.adminAuthService.validateAdminToken(
          token,
          request,
        );
        adminReq.adminUser = adminUser;
        return true;
      } catch (err) {
        // A certificate-bound token without its certificate is refused
        // outright with its RFC 6750 challenge (RFC 8705 §3).
        if (err instanceof CertificateBindingError) throw err;
        // Off by default, checked anew for each request. An access token
        // rejected here still leaves the usual API key fallback, except
        // when a proof was required and the client did not present it.
        if (
          this.configService.get<string>('MCP_REMOTE_ENABLED') === 'true' &&
          this.delegatedAdmins
        ) {
          if (err instanceof DpopTokenError) throw err;
          try {
            const admin = await this.delegatedAdmins.authenticate(
              token,
              request,
            );
            if (admin) {
              adminReq.adminUser = admin;
              return true;
            }
          } catch (error) {
            if (
              error instanceof CertificateBindingError ||
              error instanceof DpopTokenError
            ) {
              throw error;
            }
          }
        }
      }
    }

    // Fallback: the static API key, or a scoped admin API key (`iak_...`).
    const expectedKey = this.configService.get<string>('ADMIN_API_KEY');
    const providedApiKey = request.headers['x-admin-api-key'];
    const scoped =
      typeof providedApiKey === 'string' &&
      !!this.scopedKeys &&
      providedApiKey.startsWith(SCOPED_KEY_PREFIX);
    if ((expectedKey || scoped) && typeof providedApiKey === 'string') {
      const ip = resolveClientIp(request);
      // This guard can run twice for a single request — it is registered both
      // globally (APP_GUARD) and in per-controller @UseGuards. Compute the
      // admin-key rate limit once per request and reuse it; otherwise one call
      // increments the counter twice and halves the effective limit.
      const rlReq = request as AdminRequest & {
        __adminApiKeyRateLimit?: RateLimitResult;
      };
      let rateLimitResult = rlReq.__adminApiKeyRateLimit;
      if (!rateLimitResult) {
        rateLimitResult = await this.rateLimitService.checkAdminApiKeyLimit(ip);
        rlReq.__adminApiKeyRateLimit = rateLimitResult;
      }
      const headers = this.rateLimitService.computeHeaders(rateLimitResult);
      for (const [name, value] of Object.entries(headers)) {
        response.setHeader(name, value);
      }
      if (!rateLimitResult.allowed) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: 'Admin API key rate limit exceeded. Please slow down.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      if (
        expectedKey &&
        providedApiKey.length === expectedKey.length &&
        timingSafeEqual(Buffer.from(providedApiKey), Buffer.from(expectedKey))
      ) {
        // There is a single configured ADMIN_API_KEY, so a key-derived
        // fingerprint would always be the same constant — and hashing the key
        // (request- or config-sourced) trips CodeQL js/insufficient-password-hash.
        // Use a stable static identifier; the `api-key:` prefix is what
        // downstream consumers branch on (impersonation/mfa/brute-force).
        adminReq.adminUser = {
          userId: 'api-key:admin',
          roles: ['super-admin'],
        };
        return true;
      }

      if (scoped && this.scopedKeys) {
        // Checked once per request, like the rate limit above.
        const cached = request as Request & {
          __scopedAdminKey?: KeyAuthentication;
        };
        const firstCheck = !cached.__scopedAdminKey;
        const result = (cached.__scopedAdminKey ??=
          await this.scopedKeys.authenticate(providedApiKey, ip));
        if (result.ok) {
          // On the second run (a controller's @UseGuards), keep what
          // authorization made of it in between (AdminAuthorizationGuard
          // sets the roles later steps check).
          if (adminReq.adminUser?.apiKey !== result.scope) {
            adminReq.adminUser = {
              userId: `api-key:${result.scope.id}`,
              roles: [],
              apiKey: result.scope,
            };
          }
          return true;
        }
        // A real key refused for its state (revoked, expired, address) is
        // audited; an unknown value is not (anyone can send one).
        if (firstCheck && result.scope) {
          await this.scopedKeys.recordDenied(result.scope, {
            reason: result.reason,
            method: request.method,
            path: request.path,
            ipAddress: ip,
          });
        }
      }
    }

    throw new UnauthorizedException('Invalid or missing admin credentials');
  }
}
