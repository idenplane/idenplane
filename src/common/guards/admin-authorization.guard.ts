import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { adminAuthenticationRequired } from './admin-api-key.guard.js';
import {
  fullRoutePaths,
  resolveAdminRoutePolicy,
  type AdminRoutePolicy,
} from '../../admin-rbac/admin-route-policy.js';
import {
  decideKeyAccess,
  routePermission,
  type ApiKeyScope,
  type RoutePermission,
} from '../../admin-rbac/admin-permissions.js';
import { AdminApiKeysService } from '../../admin-api-keys/admin-api-keys.service.js';
import { resolveClientIp } from '../utils/proxy-ip.util.js';
import {
  accessForMethod,
  decideAdminAccess,
  ADMIN_MFA_REFUSAL_MESSAGES,
  decideAdminMfa,
  isSuperAdmin,
  SUPER_ADMIN,
  type AdminAccess,
  type AdminPrincipal,
  type ResolvedRealm,
} from '../../admin-rbac/admin-access-policy.js';
import { ACR_MFA, ACR_PASSWORD, satisfiesAcr } from '../../authn-core/acr.js';
import {
  AdminPrincipalService,
  type AuthenticatedAdmin,
} from '../../admin-rbac/admin-principal.service.js';

export type AuthorizedAdminRequest = Request & {
  adminUser?: AuthenticatedAdmin;
  adminPrincipal?: AdminPrincipal;
};

/**
 * Admin authorization: the second step after AdminApiKeyGuard
 * (authentication). Registered globally right after it, so it runs on every
 * route, on exactly the routes authentication enforces (the same four
 * conditions, through `adminAuthenticationRequired`).
 *
 * The default policy (see docs/admin-rbac):
 * - reads: any admin role; a realm-admin only in its realms;
 * - changes: super-admin, or a realm-admin in its realms;
 * - server-wide routes, and routes without a recognisable realm: super-admin;
 * - reads that reveal secrets (`@AdminSensitiveRead()`): as changes;
 * - `@AdminScope('self')`: every admin;
 * - every `@RequireAdminRoles` on the handler or controller must hold too.
 *
 * It puts the resolved principal on `request.adminPrincipal`, and the admin
 * roles from the database on `request.adminUser.roles`, so AdminRolesGuard
 * and handlers see current roles rather than the token's.
 */
@Injectable()
export class AdminAuthorizationGuard implements CanActivate {
  private readonly logger = new Logger(AdminAuthorizationGuard.name);
  private readonly policies = new WeakMap<object, AdminRoutePolicy>();
  private readonly permissions = new WeakMap<
    object,
    Map<string, RoutePermission>
  >();

  constructor(
    private readonly reflector: Reflector,
    private readonly principals: AdminPrincipalService,
    // Optional so that test modules without it keep compiling; it only
    // records refused uses of scoped keys.
    @Optional() private readonly scopedKeys?: AdminApiKeysService,
  ) {}

  private policyFor(controller: object, handler: object): AdminRoutePolicy {
    let policy = this.policies.get(handler);
    if (!policy) {
      policy = resolveAdminRoutePolicy(controller, handler);
      this.policies.set(handler, policy);
    }
    return policy;
  }

  private permissionFor(
    controller: object,
    handler: object,
    method: string,
    policy: AdminRoutePolicy,
  ): RoutePermission {
    const key = method.toUpperCase();
    let byMethod = this.permissions.get(handler);
    if (!byMethod) {
      byMethod = new Map();
      this.permissions.set(handler, byMethod);
    }
    let permission = byMethod.get(key);
    if (!permission) {
      permission = routePermission(
        method,
        fullRoutePaths(controller, handler),
        policy.scope,
      );
      byMethod.set(key, permission);
    }
    return permission;
  }

  /**
   * A scoped admin API key: its permissions and realms decide, never a role
   * (docs/docs/security/scoped-admin-api-keys.md). Deny by default: a route
   * with no permission mapped is refused. A refusal is audited.
   */
  private async authorizeScopedKey(
    request: AuthorizedAdminRequest,
    key: ApiKeyScope,
    controller: object,
    handler: object,
    policy: AdminRoutePolicy,
    access: AdminAccess,
  ): Promise<boolean> {
    const method = request.method ?? 'POST';
    const route = this.permissionFor(controller, handler, method, policy);

    let realm: ResolvedRealm | null = null;
    if (route.kind === 'permission' && policy.scope.kind === 'realm') {
      const raw: unknown = request.params?.[policy.scope.param];
      const value = Array.isArray(raw) ? (raw[0] as unknown) : raw;
      realm =
        typeof value === 'string' && value.length > 0
          ? await this.principals.resolveRealm(value, policy.scope.lookup)
          : null;
    }

    const decision = decideKeyAccess(key, route, access, policy.scope, realm);
    if (!decision.allowed) {
      this.logger.warn(
        `Admin API key ${key.id} refused ${method} ${request.path}: ${decision.reason}`,
      );
      await this.scopedKeys?.recordDenied(key, {
        reason: decision.reason,
        method,
        path: request.path,
        permission: decision.permission,
        ipAddress: resolveClientIp(request),
      });
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: 'admin_api_key_scope',
        message: `This API key does not allow this action: ${decision.reason}`,
      });
    }
    // Handlers and AdminRolesGuard behind this step read roles: the key's
    // permissions were checked above and are finer than any role, so they
    // see the API key's usual role.
    if (request.adminUser) request.adminUser.roles = [SUPER_ADMIN];
    return true;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Only HTTP admin routes exist: there is no GraphQL or RPC admin API, and
    // /ws/events is a raw WebSocket for end users, not a Nest gateway. Anything else that ever reaches a guard is refused until
    // it gets an authorization design of its own.
    if (context.getType() !== 'http') {
      throw new ForbiddenException('Admin authorization covers HTTP only');
    }

    const handler = context.getHandler();
    const controller = context.getClass();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      handler,
      controller,
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthorizedAdminRequest>();
    if (
      !adminAuthenticationRequired(
        handler,
        controller,
        request.path ?? '',
        this.reflector,
      )
    ) {
      return true;
    }

    // Authentication ran first and either set this or refused the request.
    // Anything else is a wiring fault: refuse.
    const admin = request.adminUser;
    if (!admin || typeof admin.userId !== 'string') {
      throw new UnauthorizedException('Invalid or missing admin credentials');
    }

    const principal = await this.principals.load(admin);
    request.adminPrincipal = principal;
    admin.roles = [...principal.roles];

    const policy = this.policyFor(controller, handler);

    // No method is not a read: fail closed.
    const access = accessForMethod(request.method ?? 'POST', policy);

    if (principal.apiKey) {
      return this.authorizeScopedKey(
        request,
        principal.apiKey,
        controller,
        handler,
        policy,
        access,
      );
    }

    let realm: ResolvedRealm | null = null;
    if (policy.scope.kind === 'realm' && !isSuperAdmin(principal)) {
      const raw: unknown = request.params?.[policy.scope.param];
      const value = Array.isArray(raw) ? (raw[0] as unknown) : raw;
      realm =
        typeof value === 'string' && value.length > 0
          ? await this.principals.resolveRealm(value, policy.scope.lookup)
          : null;
    }

    const decision = decideAdminAccess(principal, policy, access, realm);
    if (!decision.allowed) {
      this.logger.warn(
        `Admin ${principal.userId} refused ${request.method} ${request.path}: ${decision.reason}`,
      );
      throw new ForbiddenException(
        'Your admin role does not allow this action',
      );
    }

    // Admin console MFA (docs/docs/security/admin-mfa.md), for an admin user
    // only, never the API key. After the role check: a second factor would
    // not change a role refusal, so that one is the answer.
    if (principal.kind === 'user') {
      const enrolled = principal.mfaEnrolled === true;
      const refusal = decideAdminMfa(
        {
          tokenMfa: satisfiesAcr(admin.acr ?? ACR_PASSWORD, ACR_MFA),
          authTime: admin.authTime,
          now: Math.floor(Date.now() / 1000),
          enrolled,
          // Only read when it can matter: decideAdminMfa uses it only for
          // an admin without a factor.
          required: enrolled
            ? false
            : (await this.principals.adminMfaPolicy()).required,
        },
        policy,
      );
      if (refusal) {
        this.logger.warn(
          `Admin ${principal.userId} refused ${request.method} ${request.path}: ${refusal}`,
        );
        throw new ForbiddenException({
          statusCode: 403,
          error: 'Forbidden',
          code: refusal,
          message: ADMIN_MFA_REFUSAL_MESSAGES[refusal],
        });
      }
    }
    return true;
  }
}
