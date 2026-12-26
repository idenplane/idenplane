import { Link, useLocation, useParams } from 'react-router';
import { useEffect, useState } from 'react';
import { getAuthFlowById } from '../api/authFlows';
import { useT, type TranslationKey } from '../i18n';

// Known static segments → their label key.
const STATIC_LABELS: Record<string, TranslationKey<'layout'>> = {
  realms: 'breadcrumbs.realms',
  upgrade: 'breadcrumbs.upgrade',
  history: 'breadcrumbs.history',
  create: 'breadcrumbs.create',
  users: 'breadcrumbs.users',
  clients: 'breadcrumbs.clients',
  mtls: 'nav.mtls',
  roles: 'breadcrumbs.roles',
  groups: 'breadcrumbs.groups',
  sessions: 'breadcrumbs.sessions',
  events: 'breadcrumbs.events',
  'admin-events': 'breadcrumbs.adminEvents',
  'audit-streams': 'nav.auditStreams',
  'login-risk': 'nav.loginRisk',
  'client-scopes': 'breadcrumbs.clientScopes',
  'user-federation': 'breadcrumbs.userFederation',
  'identity-providers': 'breadcrumbs.identityProviders',
  'saml-providers': 'breadcrumbs.samlProviders',
  'auth-flows': 'breadcrumbs.authFlows',
  new: 'breadcrumbs.new',
  // The other areas, under the names the navigation gives them.
  'initial-access-tokens': 'nav.initialAccessTokens',
  'proxy-applications': 'nav.proxyApplications',
  migration: 'nav.migration',
  'consent-categories': 'nav.consentCategories',
  'consent-statistics': 'nav.consentStatistics',
  'registration-approvals': 'nav.registrationApprovals',
  'registration-fields': 'nav.registrationFields',
  'registration-settings': 'nav.registrationSettings',
  'risk-dashboard': 'nav.riskDashboard',
  'risk-policies': 'nav.riskPolicies',
  'risk-sessions': 'breadcrumbs.riskSessions',
  organizations: 'nav.organizations',
  webhooks: 'nav.webhooks',
  'service-accounts': 'nav.serviceAccounts',
  'custom-attributes': 'nav.customAttributes',
  scim: 'nav.scim',
  'authorization-policies': 'nav.authorization',
  'theme-builder': 'nav.themeBuilder',
  nhi: 'nav.nhi',
  'nhi-analytics': 'breadcrumbs.nhiAnalytics',
  'admin-accounts': 'nav.adminAccounts',
  'admin-api-keys': 'nav.adminApiKeys',
  plugins: 'nav.plugins',
  'system-status': 'nav.systemStatus',
  mfa: 'breadcrumbs.mfa',
  'change-password': 'password.title',
};

interface Crumb {
  label: string;
  to?: string;
}

function useBreadcrumbs(): Crumb[] {
  const { t } = useT('layout');
  const location = useLocation();
  const params = useParams<Record<string, string>>();
  const pathname = location.pathname;

  // Async-resolved flow name for auth-flow detail pages.
  const [flowName, setFlowName] = useState<string | null>(null);

  // Strip /console prefix for matching
  const path = pathname.replace(/^\/console/, '') || '/';
  const segments = path.split('/').filter(Boolean);

  // Reset the resolved flow name when navigating away from an auth-flow detail
  // page. Done during render (vs. an effect) to avoid a synchronous setState in
  // the effect body; the effect below only handles the async fetch. We keep the
  // previous name while navigating between auth-flow pages so it does not flash
  // to null before the new name resolves.
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    const idx = segments.indexOf('auth-flows');
    if (idx === -1 || segments.length <= idx + 1) {
      setFlowName(null);
    }
  }

  // Detect if we are on an auth-flow detail page and fetch the flow name.
  // URL pattern: /console/realms/:name/auth-flows/:flowId[/...]
  useEffect(() => {
    const authFlowsIdx = segments.indexOf('auth-flows');
    if (authFlowsIdx !== -1 && segments.length > authFlowsIdx + 1) {
      const realmName = params.name;
      const flowId = params.flowId ?? segments[authFlowsIdx + 1];
      if (realmName && flowId) {
        let cancelled = false;
        getAuthFlowById(realmName, flowId)
          .then((flow) => { if (!cancelled) setFlowName(flow.name); })
          .catch(() => { /* leave flowName null; raw ID shown as fallback */ });
        return () => { cancelled = true; };
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const crumbs: Crumb[] = [{ label: t('breadcrumbs.home'), to: '/console' }];

  if (segments.length === 0) {
    // Dashboard root — just "Home"
    return crumbs;
  }

  // Walk through segments and build breadcrumbs
  let current = '/console';

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    current = `${current}/${seg}`;

    // Determine a human-readable label
    let label = seg;

    if (Object.hasOwn(STATIC_LABELS, seg)) {
      label = t(STATIC_LABELS[seg]);
    } else {
      // Dynamic segment — check if it matches a known param pattern
      // Position 1 (after realms): realm name
      if (segments[i - 1] === 'realms') {
        label = params.name ?? seg;
      }
      // User id
      else if (segments[i - 1] === 'users') {
        label = params.id ?? seg;
      }
      // Client id
      else if (segments[i - 1] === 'clients') {
        label = params.id ?? seg;
      }
      // Group id
      else if (segments[i - 1] === 'groups') {
        label = params.groupId ?? seg;
      }
      // Client scope id
      else if (segments[i - 1] === 'client-scopes') {
        label = params.scopeId ?? seg;
      }
      // Identity provider alias
      else if (segments[i - 1] === 'identity-providers') {
        label = params.alias ?? seg;
      }
      // SAML SP id
      else if (segments[i - 1] === 'saml-providers') {
        label = params.id ?? seg;
      }
      // User federation id
      else if (segments[i - 1] === 'user-federation') {
        label = params.id ?? seg;
      }
      // Auth-flow detail: show resolved flow name instead of raw UUID.
      // Falls back to the raw segment while the fetch is in-flight.
      else if (segments[i - 1] === 'auth-flows') {
        label = flowName ?? seg;
      }
    }

    const isLast = i === segments.length - 1;
    crumbs.push({ label, to: isLast ? undefined : current });
  }

  return crumbs;
}

export default function Breadcrumbs() {
  const { t } = useT('layout');
  const crumbs = useBreadcrumbs();

  // Don't render breadcrumbs on the dashboard root (only has "Home")
  if (crumbs.length <= 1) {
    return null;
  }

  return (
    <nav aria-label={t('breadcrumbs.label')} className="mb-4 flex items-center gap-1 text-sm text-subtle">
      <ol className="flex items-center gap-1 list-none p-0 m-0">
        {crumbs.map((crumb, index) => {
          const isLast = index === crumbs.length - 1;
          return (
            <li key={index} className="flex items-center gap-1">
              {index > 0 && (
                <svg
                  className="h-4 w-4 flex-shrink-0 text-subtle rtl:-scale-x-100"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              )}
              {isLast || !crumb.to ? (
                <span
                  className={isLast ? 'font-medium text-fg' : 'text-subtle'}
                  aria-current={isLast ? 'page' : undefined}
                >
                  {crumb.label}
                </span>
              ) : (
                <Link
                  to={crumb.to}
                  className="hover:text-accent hover:underline"
                >
                  {crumb.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
