/**
 * The English strings, one file per namespace, give every key its type.
 * One namespace per area: `src/pages/<area>` and `src/components/<area>` share
 * the namespace `<area>` (kebab-case). The shell has its own: `common`,
 * `layout`, `login`, `dashboard`, `ui`. A test checks this list against the files.
 */
import type adminAccounts from './locales/en/admin-accounts.json';
import type adminApiKeys from './locales/en/admin-api-keys.json';
import type auditStreams from './locales/en/audit-streams.json';
import type authFlows from './locales/en/auth-flows.json';
import type authorization from './locales/en/authorization.json';
import type clientScopes from './locales/en/client-scopes.json';
import type clients from './locales/en/clients.json';
import type common from './locales/en/common.json';
import type consent from './locales/en/consent.json';
import type continuousVerification from './locales/en/continuous-verification.json';
import type customAttributes from './locales/en/custom-attributes.json';
import type dashboard from './locales/en/dashboard.json';
import type email from './locales/en/email.json';
import type events from './locales/en/events.json';
import type flowEditor from './locales/en/flow-editor.json';
import type groups from './locales/en/groups.json';
import type identityProviders from './locales/en/identity-providers.json';
import type layout from './locales/en/layout.json';
import type login from './locales/en/login.json';
import type loginRisk from './locales/en/login-risk.json';
import type magicLink from './locales/en/magic-link.json';
import type mfa from './locales/en/mfa.json';
import type migration from './locales/en/migration.json';
import type mtls from './locales/en/mtls.json';
import type nhi from './locales/en/nhi.json';
import type organizations from './locales/en/organizations.json';
import type plugins from './locales/en/plugins.json';
import type proxyApplications from './locales/en/proxy-applications.json';
import type realms from './locales/en/realms.json';
import type registration from './locales/en/registration.json';
import type roles from './locales/en/roles.json';
import type saml from './locales/en/saml.json';
import type scim from './locales/en/scim.json';
import type serviceAccounts from './locales/en/service-accounts.json';
import type sessions from './locales/en/sessions.json';
import type setupWizard from './locales/en/setup-wizard.json';
import type sms from './locales/en/sms.json';
import type system from './locales/en/system.json';
import type themeBuilder from './locales/en/theme-builder.json';
import type ui from './locales/en/ui.json';
import type upgrade from './locales/en/upgrade.json';
import type userFederation from './locales/en/user-federation.json';
import type users from './locales/en/users.json';
import type webhooks from './locales/en/webhooks.json';

export interface Resources {
  'admin-accounts': typeof adminAccounts;
  'admin-api-keys': typeof adminApiKeys;
  'audit-streams': typeof auditStreams;
  'auth-flows': typeof authFlows;
  authorization: typeof authorization;
  'client-scopes': typeof clientScopes;
  clients: typeof clients;
  common: typeof common;
  consent: typeof consent;
  'continuous-verification': typeof continuousVerification;
  'custom-attributes': typeof customAttributes;
  dashboard: typeof dashboard;
  email: typeof email;
  events: typeof events;
  'flow-editor': typeof flowEditor;
  groups: typeof groups;
  'identity-providers': typeof identityProviders;
  layout: typeof layout;
  login: typeof login;
  'login-risk': typeof loginRisk;
  'magic-link': typeof magicLink;
  mfa: typeof mfa;
  migration: typeof migration;
  mtls: typeof mtls;
  nhi: typeof nhi;
  organizations: typeof organizations;
  plugins: typeof plugins;
  'proxy-applications': typeof proxyApplications;
  realms: typeof realms;
  registration: typeof registration;
  roles: typeof roles;
  saml: typeof saml;
  scim: typeof scim;
  'service-accounts': typeof serviceAccounts;
  sessions: typeof sessions;
  'setup-wizard': typeof setupWizard;
  sms: typeof sms;
  system: typeof system;
  'theme-builder': typeof themeBuilder;
  ui: typeof ui;
  upgrade: typeof upgrade;
  'user-federation': typeof userFederation;
  users: typeof users;
  webhooks: typeof webhooks;
}
