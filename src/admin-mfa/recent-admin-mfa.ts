import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import {
  ADMIN_MFA_REFUSAL_MESSAGES,
  hasRecentAdminMfa,
} from '../admin-rbac/admin-access-policy.js';
import type { AuthenticatedAdmin } from '../admin-rbac/admin-principal.service.js';

/** Conditional step-up. As with @RequireRecentAdminMfa(), the route
 * decides separately whether an API key is allowed at all. */
export function assertRecentAdminMfa(admin: AuthenticatedAdmin | undefined) {
  if (!admin) throw new UnauthorizedException('Not authenticated');
  if (admin.userId.startsWith('api-key:') || hasRecentAdminMfa(admin)) return;
  const code = 'admin_recent_mfa_required';
  throw new ForbiddenException({
    statusCode: 403,
    error: 'Forbidden',
    code,
    message: ADMIN_MFA_REFUSAL_MESSAGES[code],
  });
}
