/**
 * Angular HTTP interceptor that adds the access token to requests for trusted
 * origins only: the Idenplane server and the origins listed in
 * `bearerTokenOrigins`. Requests to any other origin are passed through
 * untouched, so the token never leaks to third-party hosts.
 *
 * @example
 * ```typescript
 * // app.config.ts  (Angular 15+ standalone)
 * import { provideHttpClient, withInterceptors } from '@angular/common/http';
 * import { authInterceptor, provideIdenplane } from 'idenplane-angular';
 *
 * export const appConfig: ApplicationConfig = {
 *   providers: [
 *     provideIdenplane({
 *       url: 'https://auth.example.com',
 *       realm: 'my-realm',
 *       clientId: 'my-app',
 *       redirectUri: 'https://app.example.com/callback',
 *       bearerTokenOrigins: ['https://api.example.com'],
 *     }),
 *     provideHttpClient(withInterceptors([authInterceptor])),
 *   ],
 * };
 * ```
 *
 */

import type {
  HttpInterceptor,
  HttpRequest,
  HttpHandler,
  HttpEvent,
  HttpInterceptorFn,
} from '@angular/common/http';
import { HTTP_INTERCEPTORS, HttpErrorResponse } from '@angular/common/http';
import { Observable, defer, of, throwError } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';
import { inject, type FactoryProvider } from '@angular/core';
import { AuthService } from './auth.service.js';
import { shouldAttachToken } from './bearer-origins.js';

/** The parts of `AuthService` the interceptor uses. */
type InterceptorAuth = Pick<AuthService, 'getToken' | 'bearerTokenOrigins'> & {
  client: Pick<AuthService['client'], 'refreshTokens'>;
};

/** Attach a Bearer token to a request clone, if the token is non-null. */
function attachToken<T>(req: HttpRequest<T>, token: string | null): HttpRequest<T> {
  if (!token) return req;
  return req.clone({ setHeaders: { Authorization: `Bearer ${token}` } });
}

/**
 * Shared logic of both interceptors. Requests for an untrusted origin are
 * forwarded unchanged, and their 401 responses do not trigger a token
 * refresh. For a trusted origin the token is attached and, on a 401, the
 * tokens are refreshed once and the request retried once (#458).
 */
function intercept(
  req: HttpRequest<unknown>,
  next: (req: HttpRequest<unknown>) => Observable<HttpEvent<unknown>>,
  auth: InterceptorAuth,
): Observable<HttpEvent<unknown>> {
  if (!shouldAttachToken(req.url, auth.bearerTokenOrigins)) {
    return next(req);
  }

  const token = auth.getToken();
  return next(attachToken(req, token)).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && err.status === 401) {
        const currentToken = auth.getToken();
        // A concurrent request may already have rotated the token since this
        // request was sent, even if its refresh promise has already settled.
        const refreshed: Observable<unknown> = currentToken && currentToken !== token
          ? of(currentToken)
          : defer(() => auth.client.refreshTokens());
        return refreshed.pipe(
          catchError(() => throwError(() => err)),
          switchMap(() => next(attachToken(req, auth.getToken()))),
        );
      }
      return throwError(() => err);
    }),
  );
}

/**
 * Class-based HTTP interceptor registered by AUTH_INTERCEPTOR_PROVIDER.
 * Attaches the current access token as `Authorization: Bearer ...` to
 * requests for the Idenplane server and `bearerTokenOrigins` only.
 */
export class AuthInterceptor implements HttpInterceptor {
  constructor(private readonly auth: AuthService) {}

  intercept(req: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    return intercept(req, (r) => next.handle(r), this.auth);
  }
}

/** Register the class-based interceptor with provideHttpClient(withInterceptorsFromDi()). */
export const AUTH_INTERCEPTOR_PROVIDER: FactoryProvider = {
  provide: HTTP_INTERCEPTORS,
  useFactory: (auth: AuthService) => new AuthInterceptor(auth),
  deps: [AuthService],
  multi: true,
};

/**
 * Functional HTTP interceptor for use with `provideHttpClient(withInterceptors([...]))`.
 * (Angular 15+). Same origin rules as {@link AuthInterceptor}.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  return intercept(req, next, auth);
};
