import type { NextFunction, Request, Response } from 'express';

/**
 * The versioned admin API: `/api/v1/admin/...` serves the same routes as
 * `/admin/...`, with the same guards, body limits, rate limits, audit log
 * and responses.
 *
 * It is an alias, not a second set of routes: a middleware that runs before
 * anything else removes the `/api/v1` of an admin request from `req.url`,
 * so everything after it (CORS, body parsers, Nest's router, the admin
 * guards and RBAC, the admin-event interceptor, metrics) sees the
 * `/admin/...` path it always saw, and nothing that matches `/admin` by
 * string can miss a versioned request. `req.originalUrl` keeps the path the
 * client sent.
 *
 * Only `/api/v1/admin` and below: the protocol endpoints (`/realms/...`),
 * well-known documents, health, SCIM and hosted pages are not served under
 * `/api/v1`. Shared by main.ts and the e2e test app so the two cannot drift.
 */
export const ADMIN_API_V1_PREFIX = '/api/v1';

/**
 * `/api/v1` followed by `/admin` as a whole path segment. Case-insensitive,
 * like Express's routing of `/admin/...`.
 */
const VERSIONED_ADMIN = /^\/api\/v1(?=\/admin(?:[/?#]|$))/i;

/** Whether `url` (path and query) is in the versioned admin API. */
export function isVersionedAdminUrl(url: string | undefined): boolean {
  return VERSIONED_ADMIN.test(url ?? '');
}

/**
 * The `/admin/...` URL a versioned admin URL stands for; any other URL
 * unchanged.
 */
export function unversionedAdminUrl(url: string): string {
  return url.replace(VERSIONED_ADMIN, '');
}

/** The middleware that serves `/api/v1/admin/...` as `/admin/...`. */
export function adminApiV1Alias(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (isVersionedAdminUrl(req.url)) req.url = unversionedAdminUrl(req.url);
  next();
}

/** Registers {@link adminApiV1Alias}; call it before any other middleware. */
export function registerAdminApiV1Alias(app: {
  use(handler: typeof adminApiV1Alias): unknown;
}): void {
  app.use(adminApiV1Alias);
}
