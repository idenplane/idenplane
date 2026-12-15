import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import type { Request } from 'express';
import type { AuthenticatedAdmin } from '../admin-rbac/admin-principal.service.js';
import { delegatedActor } from './admin-event-delegation.js';
import { EventsService } from './events.service.js';
import { ResourceType, OperationType } from './event-types.js';
import type { OperationTypeValue, ResourceTypeValue } from './event-types.js';
import {
  redactAdminRepresentation,
  redactAdminResourcePath,
} from './admin-event-redaction.js';

const RESOURCE_TYPE_MAP: Array<{ pattern: RegExp; type: ResourceTypeValue }> = [
  // More-specific patterns must come before broader ones to avoid mis-classification.
  // e.g. /saml-service-providers before /service-accounts, /client-scopes before /clients
  {
    pattern: /\/saml-service-providers/,
    type: ResourceType.SAML_SERVICE_PROVIDER,
  },
  { pattern: /\/service-accounts/, type: ResourceType.SERVICE_ACCOUNT },
  { pattern: /\/client-scopes/, type: ResourceType.SCOPE },
  { pattern: /\/identity-providers/, type: ResourceType.IDP },
  { pattern: /\/user-federation/, type: ResourceType.USER_FEDERATION },
  { pattern: /\/custom-attributes/, type: ResourceType.CUSTOM_ATTRIBUTE },
  { pattern: /\/risk-assessments/, type: ResourceType.RISK_ASSESSMENT },
  { pattern: /\/auth-flows/, type: ResourceType.AUTH_FLOW },
  { pattern: /\/themes/, type: ResourceType.THEME },
  { pattern: /\/organizations/, type: ResourceType.ORGANIZATION },
  { pattern: /\/brute-force/, type: ResourceType.BRUTE_FORCE },
  { pattern: /\/webhooks/, type: ResourceType.WEBHOOK },
  { pattern: /\/policies/, type: ResourceType.AUTHORIZATION_POLICY },
  { pattern: /\/impersonat/, type: ResourceType.IMPERSONATION },
  { pattern: /\/sessions/, type: ResourceType.SESSION },
  { pattern: /\/plugins/, type: ResourceType.PLUGIN },
  { pattern: /\/migration/, type: ResourceType.MIGRATION },
  {
    pattern: /\/clients-initial-access/,
    type: ResourceType.CLIENT_INITIAL_ACCESS,
  },
  // Broad single-segment patterns last
  { pattern: /\/users/, type: ResourceType.USER },
  { pattern: /\/clients/, type: ResourceType.CLIENT },
  { pattern: /\/roles/, type: ResourceType.ROLE },
  { pattern: /\/groups/, type: ResourceType.GROUP },
  { pattern: /\/realms/, type: ResourceType.REALM },
];

const METHOD_TO_OPERATION: Record<string, OperationTypeValue> = {
  POST: OperationType.CREATE,
  PUT: OperationType.UPDATE,
  PATCH: OperationType.UPDATE,
  DELETE: OperationType.DELETE,
};

@Injectable()
export class AdminEventInterceptor implements NestInterceptor {
  constructor(private readonly eventsService: EventsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context
      .switchToHttp()
      .getRequest<Request & { adminUser?: AuthenticatedAdmin }>();
    const admin = request.adminUser;
    if (!admin?.delegated) return this.record(request, next);

    // Nest starts the handler on subscription. Start it in this request's
    // context, even for routes the interceptor itself does not record.
    const { clientId } = admin.delegated;
    return new Observable((subscriber) =>
      delegatedActor.run(
        { adminUserId: admin.userId, delegation: { via: 'mcp', clientId } },
        () => this.record(request, next).subscribe(subscriber),
      ),
    );
  }

  private record(request: Request, next: CallHandler): Observable<any> {
    const method = request.method;

    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
      return next.handle();
    // Express routes case-insensitively; compare the path in lower case so
    // `/ADMIN/...` cannot keep a write out of the audit trail.
    const path = request.path.toLowerCase();
    if (!path.startsWith('/admin/')) return next.handle();

    // Skip events API and auth endpoints
    if (path.includes('/events') || path.includes('/admin-events')) {
      return next.handle();
    }
    if (path.includes('/admin/auth/')) return next.handle();

    type AdminRequest = Request & {
      realm?: { id: string };
      adminUser?: { userId?: string; id?: string };
    };
    const adminReq = request as AdminRequest;
    const realm = adminReq.realm;
    const adminUser = adminReq.adminUser;

    // POST /admin/realms (creating a realm) has no :realmName param for
    // RealmGuard to resolve, so `realm` is never set for it — the one admin
    // write with no pre-existing realm to attach the event to. Special-case
    // it: the new realm's id is in the response body once creation succeeds.
    const isRealmCreation = method === 'POST' && path === '/admin/realms';
    // PUT/PATCH /admin/realms/{name} (the realm settings) is not behind
    // RealmGuard either: the updated realm's id is in the response body too.
    const isRealmUpdate =
      (method === 'PUT' || method === 'PATCH') &&
      /^\/admin\/realms\/[^/]+$/.test(path);

    if ((!realm && !isRealmCreation && !isRealmUpdate) || !adminUser) {
      return next.handle();
    }

    const operationType = METHOD_TO_OPERATION[method];
    if (!operationType) return next.handle();

    const resourceType = this.resolveResourceType(path);
    if (!resourceType) return next.handle();

    const representation =
      method !== 'DELETE' ? this.redactBody(request.body) : undefined;

    return next.handle().pipe(
      tap((response: unknown) => {
        const realmId = realm?.id ?? this.extractId(response);
        if (!realmId) return;
        // The new resource's id, which the request path does not have yet:
        // the webhook event for a created user or client carries it. (A new
        // realm's id is already the event's realmId.)
        const createdId =
          operationType === OperationType.CREATE && realm
            ? this.extractId(response)
            : null;

        void this.eventsService.recordAdminEvent({
          realmId,
          adminUserId: adminUser.userId ?? adminUser.id ?? 'api-key',
          operationType,
          resourceType,
          resourcePath: redactAdminResourcePath(request.path),
          representation,
          ipAddress: request.ip,
          ...(createdId ? { createdId } : {}),
        });
      }),
    );
  }

  /** Reads `id` off a successful response: the realm's when the request had
   * no realm to resolve (realm creation and update, see above), and a new
   * resource's for its webhook event. */
  private extractId(response: unknown): string | null {
    if (response && typeof response === 'object' && 'id' in response) {
      const id = (response as { id?: unknown }).id;
      return typeof id === 'string' ? id : null;
    }
    return null;
  }

  private resolveResourceType(path: string): ResourceTypeValue | null {
    for (const entry of RESOURCE_TYPE_MAP) {
      if (entry.pattern.test(path)) return entry.type;
    }
    return null;
  }

  private redactBody(body: unknown): Record<string, unknown> | undefined {
    if (!body || typeof body !== 'object') return undefined;
    return redactAdminRepresentation(body) as Record<string, unknown>;
  }
}
