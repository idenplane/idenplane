import { isIP } from 'node:net';
import { Client as LdapClient } from 'ldapts';

export interface LdapConnectionConfig {
  connectionUrl: string;
  bindDn: string;
  bindCredential: string;
  startTls: boolean;
  connectionTimeout: number;
}

export interface LdapSearchConfig {
  usersDn: string;
  userObjectClass: string;
  usernameLdapAttr: string;
  uuidLdapAttr: string;
  searchFilter?: string;
  /** Page size of the paged results control (RFC 2696); default 500. */
  pageSize?: number;
}

/** An LDAP entry: its DN and its attributes, names in lower case. */
export interface LdapEntry {
  dn: string;
  attributes: Record<string, string[]>;
}

export interface LdapUserEntry extends LdapEntry {
  uid: string;
  uuid: string;
}

export interface LdapGroupSearch {
  groupsDn: string;
  groupObjectClass: string;
  groupsFilter?: string;
  attributes: string[];
}

/** Where an LDAP operation failed: it is reported, never read as "no users". */
export type LdapFailureStage = 'connect' | 'bind' | 'search';

export class LdapOperationError extends Error {
  constructor(
    readonly stage: LdapFailureStage,
    detail: string,
  ) {
    super(
      `${
        stage === 'connect'
          ? 'LDAP connection failed'
          : stage === 'bind'
            ? 'LDAP bind failed'
            : 'LDAP search failed'
      }: ${detail}`,
    );
    this.name = 'LdapOperationError';
  }
}

const DEFAULT_PAGE_SIZE = 500;

/** Lower case, no spaces around the separators: DNs compare equal. */
export function normalizeDn(dn: string): string {
  return dn
    .split(',')
    .map((rdn) =>
      rdn
        .split('=')
        .map((part) => part.trim())
        .join('='),
    )
    .join(',')
    .toLowerCase();
}

/** LDAP generalized time (RFC 4517 §3.3.13), UTC, second precision. */
export function ldapGeneralizedTime(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:T]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

export function escapeLdapFilterValue(s: string): string {
  return s.replace(
    /[\\*()\0/]/g,
    (c) => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'),
  );
}

/** LDAP result codes (RFC 4511 §4.1.9) an admin is likely to meet. */
const RESULT_NAMES: Record<number, string> = {
  1: 'operations error',
  2: 'protocol error',
  3: 'time limit exceeded',
  4: 'size limit exceeded',
  8: 'strong authentication required',
  11: 'admin limit exceeded',
  12: 'unavailable critical extension',
  13: 'confidentiality required',
  32: 'no such object',
  34: 'invalid DN syntax',
  48: 'inappropriate authentication',
  49: 'invalid credentials',
  50: 'insufficient access rights',
  51: 'busy',
  52: 'unavailable',
  53: 'unwilling to perform',
};

/**
 * What went wrong, for the admin. An LDAP result often comes with an empty
 * diagnostic message (ldapts then says only " Code: 0x31"): name the code.
 */
function errorDetail(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown error';
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'number') {
    const text = err.message.replace(/\s*Code: 0x[0-9a-f]+\s*$/i, '').trim();
    const name = RESULT_NAMES[code] ?? 'LDAP error';
    return `${name} (LDAP result ${code})${text ? `: ${text}` : ''}`;
  }
  return err.message || 'unknown error';
}

/**
 * A failure before or during the bind: an LDAP result (invalid credentials,
 * a server refusing the bind) carries a numeric result code; anything else
 * (refused, timed out, TLS) is the connection.
 */
function bindFailure(err: unknown): LdapOperationError {
  const code = (err as { code?: unknown } | null)?.code;
  return new LdapOperationError(
    typeof code === 'number' ? 'bind' : 'connect',
    errorDetail(err),
  );
}

export class LdapClientWrapper {
  private config: LdapConnectionConfig;
  private searchConfig: LdapSearchConfig;

  constructor(config: LdapConnectionConfig, searchConfig: LdapSearchConfig) {
    this.config = config;
    this.searchConfig = searchConfig;
  }

  private createClient(): LdapClient {
    const protocol = new URL(this.config.connectionUrl).protocol;
    if (protocol !== 'ldap:' && protocol !== 'ldaps:') {
      throw new Error('LDAP URL must use ldap:// or ldaps://');
    }
    return new LdapClient({
      url: this.config.connectionUrl,
      timeout: this.config.connectionTimeout,
      connectTimeout: this.config.connectionTimeout,
      tlsOptions:
        protocol === 'ldaps:' ? { rejectUnauthorized: true } : undefined,
    });
  }

  /**
   * Connects, binds and runs `work`; always closes the connection. A
   * failure throws LdapOperationError naming the stage that failed.
   */
  private async withBoundClient<T>(
    dn: string,
    credential: string,
    work: (client: LdapClient) => Promise<T> | T,
  ): Promise<T> {
    let client: LdapClient;
    try {
      client = this.createClient();
    } catch (err) {
      throw new LdapOperationError('connect', errorDetail(err));
    }
    try {
      try {
        if (
          this.config.startTls &&
          new URL(this.config.connectionUrl).protocol === 'ldap:'
        ) {
          const hostname = new URL(this.config.connectionUrl).hostname.replace(
            /^\[|\]$/g,
            '',
          );
          await client.startTLS({
            rejectUnauthorized: true,
            host: hostname,
            servername: isIP(hostname) ? undefined : hostname,
          });
        }
        await client.bind(dn, credential);
      } catch (err) {
        throw bindFailure(err);
      }
      try {
        return await work(client);
      } catch (err) {
        if (err instanceof LdapOperationError) throw err;
        throw new LdapOperationError('search', errorDetail(err));
      }
    } finally {
      await client.unbind().catch(() => undefined);
    }
  }

  async testConnection(): Promise<{ success: boolean; error?: string }> {
    try {
      await this.withBoundClient(
        this.config.bindDn,
        this.config.bindCredential,
        () => undefined,
      );
      return { success: true };
    } catch (err: unknown) {
      return {
        success: false,
        // The underlying client's message, without our stage prefix.
        error:
          err instanceof LdapOperationError
            ? err.message.replace(/^LDAP [a-z]+ failed: /, '')
            : errorDetail(err),
      };
    }
  }

  async authenticate(username: string, password: string): Promise<boolean> {
    // LDAP servers can accept an empty password as an anonymous bind.
    if (!username || !password) return false;
    try {
      const userDn = await this.withBoundClient(
        this.config.bindDn,
        this.config.bindCredential,
        async (client) => {
          const result = await client.search(this.searchConfig.usersDn, {
            scope: 'sub',
            filter: this.buildUserFilter(username),
            sizeLimit: 1,
          });
          return result.searchEntries[0]?.dn;
        },
      );
      if (!userDn) return false;
      return await this.withBoundClient(userDn, password, () => true);
    } catch {
      return false;
    }
  }

  /** One user, for the first-login import; null if absent or on failure. */
  async searchUser(username: string): Promise<LdapUserEntry | null> {
    try {
      return await this.withBoundClient(
        this.config.bindDn,
        this.config.bindCredential,
        async (client) => {
          const result = await client.search(this.searchConfig.usersDn, {
            scope: 'sub',
            filter: this.buildUserFilter(username),
            sizeLimit: 1,
            attributes: this.userAttributes(),
          });
          return result.searchEntries.length
            ? this.toUserEntry(result.searchEntries[0])
            : null;
        },
      );
    } catch {
      return null;
    }
  }

  /**
   * Every user of the provider (or, with `modifiedSince`, those created or
   * modified since then), one page at a time. Throws LdapOperationError on
   * any connection, bind or search failure.
   */
  async searchUsers(
    options: { modifiedSince?: Date; attributes?: string[] },
    onPage: (users: LdapUserEntry[]) => Promise<void> | void,
  ): Promise<void> {
    let filter = `(objectClass=${this.searchConfig.userObjectClass})`;
    if (this.searchConfig.searchFilter) {
      filter = `(&${filter}${this.searchConfig.searchFilter})`;
    }
    if (options.modifiedSince) {
      const since = ldapGeneralizedTime(options.modifiedSince);
      filter = `(&${filter}(|(modifyTimestamp>=${since})(createTimestamp>=${since})))`;
    }
    await this.pagedSearch(
      this.searchConfig.usersDn,
      filter,
      options.attributes ?? this.userAttributes(),
      (entries) => onPage(entries.map((e) => this.toUserEntry(e))),
    );
  }

  /** Every group under `groupsDn`, one page at a time; throws on failure. */
  async searchGroups(
    search: LdapGroupSearch,
    onPage: (groups: LdapEntry[]) => Promise<void> | void,
  ): Promise<void> {
    let filter = `(objectClass=${search.groupObjectClass})`;
    if (search.groupsFilter) filter = `(&${filter}${search.groupsFilter})`;
    await this.pagedSearch(search.groupsDn, filter, search.attributes, (e) =>
      onPage(e.map((entry) => toEntry(entry))),
    );
  }

  private async pagedSearch(
    base: string,
    filter: string,
    attributes: string[],
    onPage: (entries: Record<string, unknown>[]) => Promise<void> | void,
  ): Promise<void> {
    await this.withBoundClient(
      this.config.bindDn,
      this.config.bindCredential,
      async (client) => {
        const pages = client.searchPaginated(base, {
          scope: 'sub',
          filter,
          attributes,
          paged: {
            pageSize: this.searchConfig.pageSize ?? DEFAULT_PAGE_SIZE,
          },
        });
        for await (const page of pages) {
          await onPage(page.searchEntries);
        }
      },
    );
  }

  /** All user attributes, plus the operational ones a sync reads. */
  private userAttributes(): string[] {
    return [...new Set(['*', this.searchConfig.uuidLdapAttr, 'memberOf'])];
  }

  private buildUserFilter(username: string): string {
    const base = `(&(objectClass=${this.searchConfig.userObjectClass})(${this.searchConfig.usernameLdapAttr}=${escapeLdapFilterValue(username)}))`;
    if (this.searchConfig.searchFilter) {
      return `(&${base}${this.searchConfig.searchFilter})`;
    }
    return base;
  }

  private toUserEntry(raw: Record<string, unknown>): LdapUserEntry {
    const entry = toEntry(raw);
    const first = (name: string) =>
      entry.attributes[name.toLowerCase()]?.[0] ?? '';
    return {
      ...entry,
      uid: first(this.searchConfig.usernameLdapAttr),
      uuid: first(this.searchConfig.uuidLdapAttr),
    };
  }
}

function toEntry(raw: Record<string, unknown>): LdapEntry {
  const attributes: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (name === 'dn') continue;
    const values = (Array.isArray(value) ? value : [value])
      .map((v: unknown) => {
        if (typeof v === 'string') return v;
        if (Buffer.isBuffer(v)) return v.toString('utf-8');
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        return undefined;
      })
      .filter((v): v is string => v !== undefined);
    if (values.length) attributes[name.toLowerCase()] = values;
  }
  return { dn: typeof raw['dn'] === 'string' ? raw['dn'] : '', attributes };
}
