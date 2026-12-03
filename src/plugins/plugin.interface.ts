/**
 * Plugin & Extension System Interfaces
 *
 * All plugins must implement IdenplanePlugin as the base interface.
 * Additional capability interfaces extend IdenplanePlugin.
 */

// ─── Context ──────────────────────────────────────────────────────────────────

export interface PluginContext {
  /** PrismaClient instance for database access */
  prisma: any;
  /** NestJS Logger instance scoped to the plugin name */
  logger: any;
  /** Plugin-specific configuration stored in the database */
  config: Record<string, any>;
}

// ─── Events ───────────────────────────────────────────────────────────────────

export interface PluginEvent {
  /** The event type identifier, e.g. "user.login" */
  type: string;
  /** ISO timestamp when the event occurred */
  timestamp: string;
  realmId?: string;
  userId?: string;
  sessionId?: string;
  clientId?: string;
  ipAddress?: string;
  error?: string;
  details?: Record<string, unknown>;
}

// ─── Auth Results ─────────────────────────────────────────────────────────────

export interface AuthResult {
  success: boolean;
  /**
   * With `success`: the id of the account that passed, in the realm being
   * signed in to. The server loads the account itself; an id from another
   * realm, or of a disabled account, fails the step.
   */
  userId?: string;
  /** Not used: token claims come from the account and the client's mappers. */
  claims?: Record<string, unknown>;
  /** Why the step failed. Logged on the server, never shown to the user. */
  error?: string;
  /**
   * A refusal a retry cannot fix (a locked or revoked credential): the
   * sign-in ends and no fallback runs. Without it a failure is a wrong
   * answer, and the step's fallback (if any) may run.
   */
  locked?: boolean;
}

/** One input of the page of an `auth-provider` plugin's flow step. */
export interface AuthProviderField {
  /** Form field name: a letter, then letters, digits, `_` or `-` (40 at most). */
  name: string;
  /** The label shown with the field (the plugin's own text, escaped). */
  label: string;
  /** `text` (the default) or `password`. */
  type?: 'text' | 'password';
  /** An HTML autocomplete hint, e.g. `one-time-code`. */
  autocomplete?: string;
}

/** What the server tells an `auth-provider` plugin about the sign-in. */
export interface AuthProviderRequest {
  realmId: string;
  realmName: string;
  /** The account an earlier step of the flow identified; null on the first. */
  user: { id: string; username: string; email: string | null } | null;
  ipAddress: string;
  /** The plugin's configuration, as stored with the installed plugin. */
  config: Record<string, unknown>;
}

// ─── Plugin Types ─────────────────────────────────────────────────────────────

export type PluginType =
  'auth-provider' | 'event-listener' | 'token-enrichment' | 'theme';

// ─── Base Plugin ──────────────────────────────────────────────────────────────

export interface IdenplanePlugin {
  name: string;
  version: string;
  description?: string;
  /** The plugin type — used to route plugin to the correct extension point. */
  type: PluginType;

  onInstall?(context: PluginContext): Promise<void>;
  onEnable?(context: PluginContext): Promise<void>;
  onDisable?(context: PluginContext): Promise<void>;
  onUninstall?(context: PluginContext): Promise<void>;
}

// ─── Capability Extensions ────────────────────────────────────────────────────

/**
 * A custom step of an authentication flow (step type `plugin`, config
 * `{ "plugin": "<name>" }`). The server renders a page with `fields` and
 * passes what the user typed to `authenticate`. Called only while the
 * plugin is enabled; a throw, a timeout or a malformed answer ends the
 * sign-in (fail closed).
 */
export interface AuthProviderPlugin extends IdenplanePlugin {
  type: 'auth-provider';
  /** The heading of the step's page. Default: the plugin's name. */
  displayName?: string;
  /** The inputs of the step's page. Default: one text field, `code`. */
  fields?: AuthProviderField[];
  /**
   * Checks the submitted fields. `credentials` holds only the declared
   * fields, as strings; `realm` is the realm's name.
   */
  authenticate(
    credentials: Record<string, string>,
    realm: string,
    request: AuthProviderRequest,
  ): Promise<AuthResult>;
  /** Not called by the server. */
  validateToken?(token: string): Promise<boolean>;
}

export interface EventListenerPlugin extends IdenplanePlugin {
  type: 'event-listener';
  onEvent(event: PluginEvent): Promise<void>;
  subscribedEvents: string[];
}

export interface TokenEnrichmentPlugin extends IdenplanePlugin {
  type: 'token-enrichment';
  enrichToken(token: any, user: any, realm: string): Promise<any>;
}

/** A theme that a `theme` plugin provides (see ThemePlugin). */
export interface PluginThemeBundle {
  displayName?: string;
  description?: string;
  /**
   * The theme this one extends: the templates, messages and colours it
   * does not provide come from there. Default `idenplane`; null for none.
   */
  parent?: string | null;
  /** Colour overrides (the keys of a theme.json `colors`). */
  colors?: Record<string, string>;
  /** Stylesheets each page type loads, relative to `<type>/resources/`. */
  css?: Partial<Record<'login' | 'account' | 'email', string[]>>;
  /**
   * The theme's files, by path in the layout of a theme directory:
   * `<type>/templates/<name>.hbs`,
   * `<type>/messages/messages_<locale>.properties` and
   * `<type>/resources/<path>` (stylesheets and images), where `<type>` is
   * `login`, `account` or `email`. Text as a string, binary as bytes.
   */
  files: Record<string, string | Uint8Array>;
}

/**
 * Provides a theme that realms can select (as their login, account or
 * email theme), validated like an uploaded theme asset and rendered by the
 * same template sandbox as the built-in themes. Available while the plugin
 * is enabled; while it is not, realms using it get `idenplane`.
 */
export interface ThemePlugin extends IdenplanePlugin {
  type: 'theme';
  /** The theme's name, as realms select it: lowercase letters, digits, `-`. */
  themeName: string;
  getTheme(): PluginThemeBundle | Promise<PluginThemeBundle>;
}

// ─── Type Guards ──────────────────────────────────────────────────────────────

export function isAuthProviderPlugin(
  p: IdenplanePlugin,
): p is AuthProviderPlugin {
  return p.type === 'auth-provider';
}

export function isEventListenerPlugin(
  p: IdenplanePlugin,
): p is EventListenerPlugin {
  return p.type === 'event-listener';
}

export function isTokenEnrichmentPlugin(
  p: IdenplanePlugin,
): p is TokenEnrichmentPlugin {
  return p.type === 'token-enrichment';
}

export function isThemePlugin(p: IdenplanePlugin): p is ThemePlugin {
  return p.type === 'theme';
}
