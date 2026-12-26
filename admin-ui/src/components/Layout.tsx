import { Suspense, useState, useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useParams, useNavigate, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getAllRealms } from '../api/realms';
import { useAuth } from '../hooks/useAuth';
import Breadcrumbs from './Breadcrumbs';
import { Badge, Icons, cn } from './ui';
import type { IconProps } from './ui';
import PageFallback from './PageFallback';
import ForbiddenNotice from './ForbiddenNotice';
import { usePermissions } from '../hooks/usePermissions';
import { roleLabel } from '../auth/permissions';
import { THEME_BUILDER_ENABLED } from '../features';
import { useT } from '../i18n';
import LanguageSwitch from './LanguageSwitch';

type NavItem = { to: string; label: string; icon: (p: IconProps) => React.JSX.Element; end?: boolean };

export default function Layout() {
  const { t } = useT('layout');
  const { name: routeRealm } = useParams<{ name: string }>();
  const location = useLocation();
  // The in-Layout 404 catch-all (`*`) doesn't match the `:name` param, so fall
  // back to the realm in the URL. This keeps the realm sidebar present on a
  // realm-scoped 404 (F-15); the `realms.some(...)` guard below still rejects
  // non-realm segments such as `/console/realms/create`.
  const currentRealm =
    routeRealm ?? location.pathname.match(/^\/console\/realms\/([^/]+)/)?.[1];
  const navigate = useNavigate();
  const { logout } = useAuth();
  const permissions = usePermissions();
  const [realmDropdownOpen, setRealmDropdownOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const { data: realms } = useQuery({
    queryKey: ['realms'],
    queryFn: getAllRealms,
  });

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setRealmDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const navItems: NavItem[] = currentRealm
    ? [
        { to: `/console/realms/${currentRealm}`, label: t('nav.overview'), icon: Icons.Activity },
        { to: `/console/realms/${currentRealm}/users`, label: t('nav.users'), icon: Icons.Users },
        { to: `/console/realms/${currentRealm}/clients`, label: t('nav.clients'), icon: Icons.Clients },
        { to: `/console/realms/${currentRealm}/mtls`, label: t('nav.mtls'), icon: Icons.ShieldCheck },
        { to: `/console/realms/${currentRealm}/initial-access-tokens`, label: t('nav.initialAccessTokens'), icon: Icons.Keys },
        { to: `/console/realms/${currentRealm}/proxy-applications`, label: t('nav.proxyApplications'), icon: Icons.Globe },
        { to: `/console/realms/${currentRealm}/roles`, label: t('nav.roles'), icon: Icons.Roles },
        { to: `/console/realms/${currentRealm}/groups`, label: t('nav.groups'), icon: Icons.Groups },
        { to: `/console/realms/${currentRealm}/client-scopes`, label: t('nav.clientScopes'), icon: Icons.Code },
        { to: `/console/realms/${currentRealm}/consent-categories`, label: t('nav.consentCategories'), icon: Icons.ShieldCheck },
        { to: `/console/realms/${currentRealm}/consent-statistics`, label: t('nav.consentStatistics'), icon: Icons.Trend },
        { to: `/console/realms/${currentRealm}/sessions`, label: t('nav.sessions'), icon: Icons.Sessions },
        { to: `/console/realms/${currentRealm}/events`, label: t('nav.events'), icon: Icons.Events },
        { to: `/console/realms/${currentRealm}/admin-events`, label: t('nav.adminEvents'), icon: Icons.Clock },
        {
          to: `/console/realms/${currentRealm}/audit-streams`,
          label: t('nav.auditStreams'),
          icon: Icons.Globe,
        },
        {
          to: `/console/realms/${currentRealm}/login-risk`,
          label: t('nav.loginRisk'),
          icon: Icons.Trend,
        },
        { to: `/console/realms/${currentRealm}/user-federation`, label: t('nav.userFederation'), icon: Icons.Database },
        { to: `/console/realms/${currentRealm}/identity-providers`, label: t('nav.identityProviders'), icon: Icons.Idp },
        { to: `/console/realms/${currentRealm}/saml-providers`, label: t('nav.samlProviders'), icon: Icons.Globe },
        { to: `/console/realms/${currentRealm}/auth-flows`, label: t('nav.authFlows'), icon: Icons.Build },
        { to: `/console/realms/${currentRealm}/registration-settings`, label: t('nav.registrationSettings'), icon: Icons.Settings },
        { to: `/console/realms/${currentRealm}/registration-approvals`, label: t('nav.registrationApprovals'), icon: Icons.Clock },
        { to: `/console/realms/${currentRealm}/registration-fields`, label: t('nav.registrationFields'), icon: Icons.Code },
        { to: `/console/realms/${currentRealm}/risk-dashboard`, label: t('nav.riskDashboard'), icon: Icons.ShieldCheck },
        { to: `/console/realms/${currentRealm}/risk-policies`, label: t('nav.riskPolicies'), icon: Icons.Roles },
        { to: `/console/realms/${currentRealm}/webhooks`, label: t('nav.webhooks'), icon: Icons.Globe },
        { to: `/console/realms/${currentRealm}/service-accounts`, label: t('nav.serviceAccounts'), icon: Icons.Clients },
        { to: `/console/realms/${currentRealm}/organizations`, label: t('nav.organizations'), icon: Icons.Groups },
        { to: `/console/realms/${currentRealm}/custom-attributes`, label: t('nav.customAttributes'), icon: Icons.Code },
        { to: `/console/realms/${currentRealm}/scim`, label: t('nav.scim'), icon: Icons.Database },
        { to: `/console/realms/${currentRealm}/authorization-policies`, label: t('nav.authorization'), icon: Icons.Roles },
        // Unfinished (see features.ts): hidden unless the console is built with it.
        ...(THEME_BUILDER_ENABLED
          ? [{ to: `/console/realms/${currentRealm}/theme-builder`, label: t('nav.themeBuilder'), icon: Icons.Sun }]
          : []),
        { to: `/console/realms/${currentRealm}/nhi`, label: t('nav.nhi'), icon: Icons.Server },
        { to: `/console/realms/${currentRealm}/nhi-analytics`, label: t('breadcrumbs.nhiAnalytics'), icon: Icons.Trend },
        // Imports run through /admin/migration, a server-wide (super-admin) API.
        ...(permissions.canManageServer
          ? [{ to: `/console/realms/${currentRealm}/migration`, label: t('nav.migration'), icon: Icons.Download }]
          : []),
      ]
    : [];

  // Server-wide pages are for super-admins only; the server refuses the rest.
  const globalNav: NavItem[] = [
    { to: '/console', label: t('nav.dashboard'), icon: Icons.Dashboard, end: true },
    { to: '/console/realms', label: t('nav.realms'), icon: Icons.Realms, end: false },
    ...(permissions.canManageServer
      ? [
          { to: '/console/admin-accounts', label: t('nav.adminAccounts'), icon: Icons.Shield, end: false },
          { to: '/console/admin-api-keys', label: t('nav.adminApiKeys'), icon: Icons.Keys, end: false },
          { to: '/console/plugins', label: t('nav.plugins'), icon: Icons.Zap, end: false },
          { to: '/console/system-status', label: t('nav.systemStatus'), icon: Icons.Server, end: false },
          { to: '/console/upgrade', label: t('nav.upgrade'), icon: Icons.Upgrade, end: false },
        ]
      : []),
  ];
  const realmReadOnly = !!currentRealm && permissions.known && !permissions.canWriteRealm(currentRealm);

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'group relative flex items-center gap-2.5 rounded-md px-2.5 py-[7px] text-[13px] transition-colors',
      isActive
        ? 'bg-sidebar-active font-medium text-white'
        : 'text-sidebar-fg hover:bg-sidebar-hover hover:text-white',
    );

  const activeBar = (
    <span className="absolute -start-1 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-emerald shadow-[0_0_8px_rgba(16,185,129,0.5)]" />
  );

  return (
    <div className="flex h-screen bg-canvas">
      {/* Skip navigation link — visible on focus for keyboard users */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:outline-none"
      >
        {t('skipToContent')}
      </a>

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 md:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={cn(
          'fixed inset-y-0 start-0 z-40 flex w-64 transform flex-col border-e border-sidebar-line bg-sidebar text-sidebar-fg transition-transform duration-200 md:relative md:translate-x-0',
          // Off-screen on small screens until opened; the start side flips in RTL.
          sidebarOpen ? 'translate-x-0' : '-translate-x-full rtl:translate-x-full md:rtl:translate-x-0',
        )}
        aria-label={t('sidebar')}
      >
        <div className="flex h-16 shrink-0 items-center border-b border-sidebar-line px-6">
          {/* Dark-background wordmark; the image already includes the
              "idenplane" text, so no separate label span is needed. */}
          <img src="/console/idenplane-logo-dark.png" alt="Idenplane" className="h-9 w-auto" />
        </div>

        {/* Realm switcher */}
        <div className="relative px-3 pt-3" ref={dropdownRef}>
          <button
            onClick={() => setRealmDropdownOpen(!realmDropdownOpen)}
            aria-haspopup="listbox"
            aria-expanded={realmDropdownOpen}
            aria-label={currentRealm ? t('realmSwitcher.current', { realm: currentRealm }) : t('realmSwitcher.select')}
            className="flex w-full items-center gap-2.5 rounded-lg border border-white/10 bg-surface/[0.03] px-2.5 py-2 text-start transition-colors hover:bg-surface/[0.06] focus-visible:outline-none focus-visible:shadow-[var(--shadow-focus)]"
          >
            <span className="flex h-[22px] w-[22px] items-center justify-center rounded-md bg-gradient-to-br from-cyan-500 to-violet-600 text-[10px] font-bold text-white">
              {(currentRealm || 'R')[0].toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[9.5px] font-semibold uppercase tracking-[0.08em] text-sidebar-muted">{t('realmSwitcher.label')}</span>
              <span className="block truncate font-mono text-[12.5px] font-medium text-white">
                {currentRealm || t('realmSwitcher.placeholder')}
              </span>
            </span>
            <Icons.ChevronD className="h-3.5 w-3.5 text-sidebar-muted" />
          </button>

          {realmDropdownOpen && realms && (
            <ul
              role="listbox"
              aria-label={t('realmSwitcher.list')}
              className="absolute start-3 end-3 z-50 mt-1 animate-fade-up rounded-xl border border-line bg-surface p-1 shadow-float"
            >
              {realms.map((realm) => (
                <li key={realm.id} role="option" aria-selected={realm.name === currentRealm}>
                  <button
                    onClick={() => {
                      navigate(`/console/realms/${realm.name}`);
                      setRealmDropdownOpen(false);
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2.5 py-[7px] text-start font-mono text-[12.5px] transition-colors',
                      realm.name === currentRealm
                        ? 'bg-accent-soft font-semibold text-accent-strong'
                        : 'text-fg hover:bg-hover',
                    )}
                  >
                    <span className="flex-1 truncate">{realm.displayName || realm.name}</span>
                    {realm.name === currentRealm && <Icons.Check className="h-3.5 w-3.5" />}
                  </button>
                </li>
              ))}
              {realms.length === 0 && <li className="px-3 py-2 text-sm text-subtle">{t('realmSwitcher.empty')}</li>}
            </ul>
          )}
        </div>

        {/* Nav */}
        <nav aria-label={t('nav.main')} className="mt-3 flex-1 overflow-y-auto px-3 pb-4">
          <div className="px-2.5 pb-1 pt-2.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-sidebar-muted">
            {t('nav.global')}
          </div>
          {globalNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink key={item.to} to={item.to} end={item.end} onClick={() => setSidebarOpen(false)} className={navLinkClass}>
                {({ isActive }) => (
                  <>
                    {isActive && activeBar}
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}

          {currentRealm && realms?.some((r) => r.name === currentRealm) && (
            <div className="mt-3">
              <div
                className="px-2.5 pb-1 pt-2.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-sidebar-muted"
                aria-hidden="true"
              >
                {currentRealm}
              </div>
              <nav aria-label={t('nav.realmNavigation', { realm: currentRealm })}>
                {navItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink key={item.to} to={item.to} end onClick={() => setSidebarOpen(false)} className={navLinkClass}>
                      {({ isActive }) => (
                        <>
                          {isActive && activeBar}
                          <Icon className="h-4 w-4 shrink-0" />
                          <span>{item.label}</span>
                        </>
                      )}
                    </NavLink>
                  );
                })}
              </nav>
            </div>
          )}
        </nav>
      </aside>

      {/* Main content */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Top bar */}
        <header className="flex h-14 items-center justify-between border-b border-line bg-topbar px-3 xl:px-6">
          <div className="flex min-w-0 items-center gap-2 sm:gap-4">
            <button
              onClick={() => setSidebarOpen(true)}
              aria-label={t('header.openMenu')}
              aria-expanded={sidebarOpen}
              className="text-muted hover:text-fg md:hidden"
            >
              <Icons.Menu className="h-6 w-6" />
            </button>
            {currentRealm && (
              <span className="hidden truncate font-mono text-xs text-subtle md:inline">{currentRealm}</span>
            )}
            {realmReadOnly && (
              <span title={t('header.readOnlyHint')}>
                <Badge variant="warning" size="sm">
                  <Icons.Lock className="h-3 w-3" />
                  <span className="sr-only min-[375px]:not-sr-only">{t('header.readOnly')}</span>
                </Badge>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-2 xl:gap-3">
            <LanguageSwitch />
            {permissions.known && (
              <span className="hidden max-w-36 truncate text-xs text-muted lg:inline xl:max-w-52" data-testid="signed-in-as">
                {permissions.username ?? t('role.apiKey')}
                <Badge variant="neutral" size="sm" className="ms-2">{roleLabel(permissions)}</Badge>
              </span>
            )}
            {permissions.known && !permissions.isApiKey && (
              <>
                <Link
                  to="/console/change-password"
                  aria-label={t('password.title')}
                  title={t('password.title')}
                  className="inline-flex h-9 items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-fg"
                >
                  <Icons.Keys className="h-4 w-4" />
                  <span className="hidden xl:inline">{t('password.title')}</span>
                </Link>
                <Link
                  to="/console/mfa"
                  aria-label={t('header.twoFactor')}
                  title={t('header.twoFactor')}
                  className="hidden h-9 items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-fg sm:inline-flex"
                >
                  <Icons.ShieldCheck className="h-4 w-4" />
                  <span className="hidden lg:inline">{t('header.twoFactor')}</span>
                </Link>
              </>
            )}
            <button
              onClick={logout}
              aria-label={t('header.logout')}
              title={t('header.logout')}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3.5 text-[13.5px] font-medium text-fg shadow-soft transition-all duration-150 hover:border-subtle hover:bg-hover focus-visible:outline-none focus-visible:shadow-[var(--shadow-focus)]"
            >
              <Icons.Logout className="h-4 w-4" />
              <span className="hidden sm:inline">{t('header.logout')}</span>
            </button>
          </div>
        </header>
        <ForbiddenNotice />

        {/* Page content */}
        <main id="main-content" className="flex-1 overflow-y-auto p-4 sm:p-6" tabIndex={-1}>
          <Breadcrumbs />
          {/* Keeps the shell on screen while the next page's chunk loads. */}
          <Suspense fallback={<PageFallback />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
