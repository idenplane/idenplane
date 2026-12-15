import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Some admin events are written by the handler or a service (for example,
 * a credentials export or a SCIM token change), some by the interceptor.
 * Keep the authenticated actor for both, including where the writer would
 * otherwise record a system action. Never put the bearer token here.
 */
export type DelegatedActor = {
  adminUserId: string;
  delegation: { via: 'mcp'; clientId: string };
};

export const delegatedActor = new AsyncLocalStorage<DelegatedActor>();
