/**
 * idenplane-angular — Angular SDK for Idenplane
 */

export { IdenplaneModule, provideIdenplane } from './auth.module.js';
export { AuthService } from './auth.service.js';
export type { LoginOptions } from './auth.service.js';
export { AuthGuard, authGuard } from './auth.guard.js';
export type { AuthRouteData } from './auth.guard.js';
export { AUTH_INTERCEPTOR_PROVIDER, AuthInterceptor, authInterceptor } from './auth.interceptor.js';
export { IDENPLANE_CONFIG } from './auth.config.js';
export { normalizeOrigin, resolveBearerTokenOrigins, shouldAttachToken } from './bearer-origins.js';
export type { IdenplaneConfig } from './auth.config.js';
