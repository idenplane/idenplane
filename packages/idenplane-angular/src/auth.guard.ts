/**
 * Angular route guard for Idenplane.
 *
 * @example
 * ```typescript
 * // app.routes.ts
 * import { authGuard } from 'idenplane-angular';
 *
 * export const routes: Routes = [
 *   { path: 'dashboard', component: DashboardComponent, canActivate: [authGuard] },
 *   {
 *     path: 'admin',
 *     component: AdminComponent,
 *     canActivate: [authGuard],
 *     data: { roles: ['admin'] },
 *   },
 * ];
 * ```
 */

import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { filter, take } from 'rxjs/operators';
import { AuthService } from './auth.service.js';

/** Extended route data fields recognised by authGuard. */
export interface AuthRouteData {
  /** Realm roles the user must have ALL of to access this route. */
  roles?: string[];
  /** Override the default login redirect path for this route. */
  loginPath?: string;
}

export const authGuard: CanActivateFn = async (route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);

  // Wait for auth initialization to complete
  await firstValueFrom(
    auth.isLoading$.pipe(
      filter((loading) => !loading),
      take(1),
    ),
  );

  if (!auth.isAuthenticated) {
    const loginPath = (route.data as AuthRouteData)?.loginPath ?? '/login';
    return router.createUrlTree([loginPath], {
      queryParams: { next: state.url },
    });
  }

  // Role check
  const requiredRoles = (route.data as AuthRouteData)?.roles ?? [];
  if (requiredRoles.length > 0) {
    const hasAll = requiredRoles.every((role) => auth.hasRole(role));
    if (!hasAll) {
      const loginPath = (route.data as AuthRouteData)?.loginPath ?? '/login';
      return router.createUrlTree([loginPath], {
        queryParams: { error: 'forbidden' },
      });
    }
  }

  return true;
};

/** @deprecated Use authGuard. */
export type AuthGuard = CanActivateFn;
/** @deprecated Use authGuard. */
export const AuthGuard: AuthGuard = authGuard;
