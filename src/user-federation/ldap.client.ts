import { isIP } from 'node:net';
import { Attribute, Change, Client as LdapClient } from 'ldapts';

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
  /** Read all AD ranges of this attribute before returning each group. */
  rangedAttribute?: string;
}

/** One attribute to write: its new values, or none to remove it. */
export interface LdapAttributeChange {
  attribute: string;
  values: string[];
}

/** What the directory server supports, from its root DSE. */
export interface LdapServerInfo {
  /** Active Directory (supportedCapabilities has LDAP_CAP_ACTIVE_DIRECTORY_OID). */
  activeDirectory: boolean;
  /** The password modify extended operation (RFC 3062). */
  passwordModify: boolean;
}

/** Where an LDAP operation failed: it is reported, never read as "no users". */
export type LdapFailureStage = 'connect' | 'bind' | 'search' | 'write';

const STAGE_MESSAGES: Record<LdapFailureStage, string> = {
  connect: 'LDAP connection failed',
  bind: 'LDAP bind failed',
  search: 'LDAP search failed',
  write: 'LDAP write failed',
};

export class LdapOperationError extends Error {
  constructor(
    readonly stage: LdapFailureStage,
    detail: string,
    /** The LDAP result code, when the server answered with one. */
    readonly code?: number,
  ) {
    super(`${STAGE_MESSAGES[stage]}: ${detail}`);
    this.name = 'LdapOperationError';
  }
}

const DEFAULT_PAGE_SIZE = 500;
/** LDAP_CAP_ACTIVE_DIRECTORY_OID. */
const AD_CAPABILITY = '1.2.840.113556.1.4.800';
/** LDAP_MATCHING_RULE_IN_CHAIN (Active Directory). */
export const MATCHING_RULE_IN_CHAIN = '1.2.840.113556.1.4.1941';
/** Password Modify Extended Operation (RFC 3062). */
const PASSWORD_MODIFY_OID = '1.3.6.1.4.1.4203.1.11.1';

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

/** Locate the AD range attribute, whose name includes the returned bounds. */
export function rangedAttributeName(
  attributes: Record<string, unknown>,
  attribute: string,
): string | undefined {
  return Object.keys(attributes).find((name) =>
    name.toLowerCase().startsWith(`${attribute.toLowerCase()};range=`),
  );
}

/** AD account flags, when the entry has the Active Directory user schema. */
export function adAccountDisabled(entry: LdapUserEntry): boolean | undefined {
  const accountControl = entry.attributes['useraccountcontrol']?.[0];
  if (!accountControl || !/^\d+$/.test(accountControl)) return undefined;
  const computed = Number(
    entry.attributes['msds-user-account-control-computed']?.[0],
  );
  return (Number(accountControl) & 0x12) !== 0 || (computed & 0x10) !== 0;
}

/** Whether the UUID attribute is Active Directory's binary objectGUID. */
export function isBinaryGuidAttribute(attribute: string): boolean {
  return attribute.toLowerCase() === 'objectguid';
}

/**
 * Active Directory's objectGUID (16 bytes) as the usual GUID string, as
 * Keycloak shows it: the first three groups are little-endian
 * ("{3,2,1,0}-{5,4}-{7,6}-{8,9}-{10..15}").
 */
export function decodeObjectGuid(bytes: Buffer): string {
  if (bytes.length !== 16) return bytes.toString('hex');
  const hex = (order: number[]) =>
    order.map((i) => bytes[i].toString(16).padStart(2, '0')).join('');
  return [
    hex([3, 2, 1, 0]),
    hex([5, 4]),
    hex([7, 6]),
    hex([8, 9]),
    hex([10, 11, 12, 13, 14, 15]),
  ].join('-');
}

/** The bytes of a GUID string, as a filter value (`\xx` escapes). */
export function objectGuidFilterValue(guid: string): string | null {
  const hex = guid.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) return null;
  const b = Buffer.from(hex, 'hex');
  const order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
  return order.map((i) => '\\' + b[i].toString(16).padStart(2, '0')).join('');
}

/** BER: a tag, its definite length, its content. */
function ber(tag: number, content: Buffer): Buffer {
  const n = content.length;
  let length: Buffer;
  if (n < 0x80) {
    length = Buffer.from([n]);
  } else {
    const bytes: number[] = [];
    for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
    length = Buffer.from([0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([Buffer.from([tag]), length, content]);
}

/**
 * PasswdModifyRequestValue (RFC 3062): SEQUENCE { userIdentity [0],
 * newPasswd [2] }. No oldPasswd: the service account sets it.
 */
export function passwordModifyRequestValue(
  dn: string,
  password: string,
): Buffer {
  return ber(
    0x30,
    Buffer.concat([
      ber(0x80, Buffer.from(dn, 'utf-8')),
      ber(0x82, Buffer.from(password, 'utf-8')),
    ]),
  );
}

/** RFC 4511 result codes the write-back acts on. */
export const LDAP_NO_SUCH_ATTRIBUTE = 16;
export const LDAP_ATTRIBUTE_OR_VALUE_EXISTS = 20;
export const LDAP_NO_SUCH_OBJECT = 32;
export const LDAP_ENTRY_ALREADY_EXISTS = 68;

/**
 * The value a groupOfNames or groupOfUniqueNames keeps when its last member
 * leaves: those classes need at least one member. Keycloak uses the same
 * value, so a group either of them emptied reads the same.
 */
export const EMPTY_MEMBERSHIP_PLACEHOLDER = 'cn=empty-membership-placeholder';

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
  16: 'no such attribute',
  17: 'undefined attribute type',
  19: 'constraint violation',
  21: 'invalid attribute syntax',
  32: 'no such object',
  34: 'invalid DN syntax',
  48: 'inappropriate authentication',
  49: 'invalid credentials',
  50: 'insufficient access rights',
  51: 'busy',
  52: 'unavailable',
  53: 'unwilling to perform',
  64: 'naming violation',
  65: 'object class violation',
  68: 'entry already exists',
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

/** A write the server refused, with its result code. */
function writeFailure(err: unknown): LdapOperationError {
  const code = (err as { code?: unknown } | null)?.code;
  return new LdapOperationError(
    'write',
    errorDetail(err),
    typeof code === 'number' ? code : undefined,
  );
}

/**
 * An attribute value as it goes into a DN (RFC 4514 §2.4): the special
 * characters escaped, and a leading space or "#" and a trailing space.
 */
export function escapeDnValue(value: string): string {
  return value.replace(/[\\,+"<>;=\0]|^[ #]| $/g, (c) =>
    c === '\0' ? '\\00' : `\\${c}`,
  );
}

/** The DN an entry is under: everything after its first RDN. */
export function parentDn(dn: string): string {
  for (let i = 0; i < dn.length; i++) {
    if (dn[i] === '\\') {
      i++;
      continue;
    }
    if (dn[i] === ',') return dn.slice(i + 1).trim();
  }
  return '';
}

/** One change of an entry's attribute: values added, deleted or replaced. */
export interface LdapValueChange {
  operation: 'add' | 'delete' | 'replace';
  attribute: string;
  values: string[];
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

/**
 * Why a provider must not write to the directory over this connection, or
 * null: a password (and profile data) never travels in clear text, so
 * writes need ldaps:// or StartTLS.
 */
export function writeTransportProblem(config: {
  connectionUrl: string;
  startTls: boolean;
}): string | null {
  let protocol: string;
  try {
    protocol = new URL(config.connectionUrl).protocol;
  } catch {
    return 'the connection URL is not a valid LDAP URL';
  }
  if (protocol === 'ldaps:') return null;
  if (protocol === 'ldap:' && config.startTls) return null;
  return 'writing to LDAP needs an encrypted connection: use ldaps:// or turn on StartTLS';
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

  private withServiceClient<T>(
    work: (client: LdapClient) => Promise<T> | T,
  ): Promise<T> {
    return this.withBoundClient(
      this.config.bindDn,
      this.config.bindCredential,
      work,
    );
  }

  async testConnection(): Promise<{ success: boolean; error?: string }> {
    try {
      await this.withServiceClient(() => undefined);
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
    return (await this.authenticateEntry(username, password)) !== null;
  }

  /**
   * Checks a user's password with a bind as the user's entry; returns the
   * entry (with its attributes and UUID) on success, null otherwise.
   */
  async authenticateEntry(
    username: string,
    password: string,
  ): Promise<LdapUserEntry | null> {
    // LDAP servers can accept an empty password as an anonymous bind.
    if (!username || !password) return null;
    try {
      const entry = await this.findUser({ username });
      if (!entry) return null;
      return await this.withBoundClient(entry.dn, password, () => entry);
    } catch {
      return null;
    }
  }

  /**
   * Checks the password of a known entry (by DN), e.g. the current
   * password before a change.
   */
  async verifyPassword(dn: string, password: string): Promise<boolean> {
    if (!dn || !password) return false;
    try {
      return await this.withBoundClient(dn, password, () => true);
    } catch {
      return false;
    }
  }

  /** One user, for the first-login import; null if absent or on failure. */
  async searchUser(username: string): Promise<LdapUserEntry | null> {
    try {
      return await this.findUser({ username });
    } catch {
      return null;
    }
  }

  /**
   * One user, by its UUID when given (a renamed entry is still found), else
   * by username. Throws LdapOperationError on failure.
   */
  async findUser(by: {
    username?: string;
    uuid?: string | null;
  }): Promise<LdapUserEntry | null> {
    let filter: string | null = null;
    if (by.uuid) filter = this.buildUuidFilter(by.uuid);
    else if (by.username) filter = this.buildUserFilter(by.username);
    if (!filter) return null;
    const query = filter;
    return this.withServiceClient(async (client) => {
      const result = await client.search(this.searchConfig.usersDn, {
        scope: 'sub',
        filter: query,
        sizeLimit: 1,
        attributes: this.userAttributes(),
        explicitBufferAttributes: this.binaryAttributes(),
      });
      return result.searchEntries.length
        ? this.toUserEntry(result.searchEntries[0])
        : null;
    });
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
    let filter = this.baseUserFilter();
    if (options.modifiedSince) {
      const since = ldapGeneralizedTime(options.modifiedSince);
      filter = `(&${filter}(|(modifyTimestamp>=${since})(createTimestamp>=${since})))`;
    }
    const attributes = options.attributes
      ? [...new Set([...options.attributes, this.searchConfig.uuidLdapAttr])]
      : this.userAttributes();
    await this.pagedSearch(
      this.searchConfig.usersDn,
      filter,
      attributes,
      (entries) => onPage(entries.map((e) => this.toUserEntry(e))),
    );
  }

  /**
   * The users that are members of a group directly or through nested
   * groups, by Active Directory's LDAP_MATCHING_RULE_IN_CHAIN on memberOf.
   * Only Active Directory supports the rule.
   */
  async searchUsersInGroupChain(
    groupDn: string,
    onPage: (users: LdapUserEntry[]) => Promise<void> | void,
  ): Promise<void> {
    const filter = `(&${this.baseUserFilter()}(memberOf:${MATCHING_RULE_IN_CHAIN}:=${escapeLdapFilterValue(groupDn)}))`;
    await this.pagedSearch(
      this.searchConfig.usersDn,
      filter,
      [this.searchConfig.usernameLdapAttr, this.searchConfig.uuidLdapAttr],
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
    await this.pagedSearch(
      search.groupsDn,
      filter,
      search.attributes,
      async (entries, client) => {
        for (const entry of entries) {
          if (
            search.rangedAttribute &&
            rangedAttributeName(entry, search.rangedAttribute)
          ) {
            entry[search.rangedAttribute.toLowerCase()] = await this.readRanges(
              client,
              entry,
              search.rangedAttribute,
            );
          }
        }
        await onPage(entries.map(toEntry));
      },
    );
  }

  private async readRanges(
    client: LdapClient,
    first: Record<string, unknown>,
    attribute: string,
  ): Promise<string[]> {
    const dn = toEntry(first).dn;
    const values: string[] = [];
    let entry = first;
    let start = 0;
    for (;;) {
      const name = rangedAttributeName(entry, attribute);
      const range = name?.slice(name.indexOf('=') + 1);
      const bounds = range?.match(/^(\d+)-(\d+|\*)$/);
      const page = name
        ? toEntry(entry).attributes[name.toLowerCase()]
        : undefined;
      if (!bounds || Number(bounds[1]) !== start || !page?.length) {
        throw new LdapOperationError(
          'search',
          `Incomplete ${attribute} ranges for group '${dn}'; memberships kept`,
        );
      }
      for (const value of page) values.push(value);
      if (bounds[2] === '*') return values;
      const end = Number(bounds[2]);
      if (!Number.isSafeInteger(end) || end - start + 1 !== page.length) {
        throw new LdapOperationError(
          'search',
          `Invalid ${attribute} range for group '${dn}'; memberships kept`,
        );
      }
      start = end + 1;
      const result = await client.search(dn, {
        scope: 'base',
        attributes: [`${attribute};range=${start}-*`],
      });
      entry = result.searchEntries[0] ?? {};
    }
  }

  /** What the server supports, from its root DSE; throws on failure. */
  async serverInfo(): Promise<LdapServerInfo> {
    return this.withServiceClient((client) => readServerInfo(client));
  }

  /**
   * Replaces (or, with no values, removes) attributes of an entry, as the
   * service account. Refused over an unencrypted connection. Throws
   * LdapOperationError ('write') when the server refuses the change.
   */
  async modifyEntry(dn: string, changes: LdapAttributeChange[]): Promise<void> {
    this.assertWritable();
    if (!changes.length) return;
    await this.withServiceClient(async (client) => {
      try {
        await client.modify(
          dn,
          changes.map(
            (c) =>
              new Change({
                operation: 'replace',
                modification: new Attribute({
                  type: c.attribute,
                  values: c.values,
                }),
              }),
          ),
        );
      } catch (err) {
        throw writeFailure(err);
      }
    });
  }

  /**
   * Sets an entry's password, as the service account: `unicodePwd` on
   * Active Directory (which takes it only over TLS), the password modify
   * extended operation (RFC 3062) where the server offers it, so it hashes
   * the password by its own policy, else `userPassword`. Refused over an
   * unencrypted connection.
   */
  async setPassword(dn: string, password: string): Promise<void> {
    this.assertWritable();
    await this.withServiceClient(async (client) => {
      const info = await readServerInfo(client);
      try {
        if (info.activeDirectory) {
          await client.modify(
            dn,
            new Change({
              operation: 'replace',
              modification: new Attribute({
                type: 'unicodePwd',
                values: [Buffer.from(`"${password}"`, 'utf16le')],
              }),
            }),
          );
        } else if (info.passwordModify) {
          await client.exop(
            PASSWORD_MODIFY_OID,
            passwordModifyRequestValue(dn, password),
          );
        } else {
          await client.modify(
            dn,
            new Change({
              operation: 'replace',
              modification: new Attribute({
                type: 'userPassword',
                values: [password],
              }),
            }),
          );
        }
      } catch (err) {
        throw writeFailure(err);
      }
    });
  }

  /**
   * Adds an entry, as the service account. Throws LdapOperationError
   * ('write'; `code` 68 when the DN is taken).
   */
  async addEntry(
    dn: string,
    attributes: Record<string, string[]>,
  ): Promise<void> {
    this.assertWritable();
    await this.withServiceClient(async (client) => {
      try {
        await client.add(
          dn,
          Object.entries(attributes).map(
            ([type, values]) => new Attribute({ type, values }),
          ),
        );
      } catch (err) {
        throw writeFailure(err);
      }
    });
  }

  /** Deletes an entry, as the service account; a missing one is no error. */
  async deleteEntry(dn: string): Promise<void> {
    this.assertWritable();
    await this.withServiceClient(async (client) => {
      try {
        await client.del(dn);
      } catch (err) {
        const failure = writeFailure(err);
        if (failure.code !== LDAP_NO_SUCH_OBJECT) throw failure;
      }
    });
  }

  /**
   * Renames an entry (modify DN) to `newDn`, its whole new DN under the
   * same parent; the old RDN value leaves the entry.
   */
  async renameEntry(dn: string, newDn: string): Promise<void> {
    this.assertWritable();
    await this.withServiceClient(async (client) => {
      try {
        await client.modifyDN(dn, newDn);
      } catch (err) {
        throw writeFailure(err);
      }
    });
  }

  /**
   * Adds, deletes or replaces values of an entry in one modify, as the
   * service account. A result code in `tolerate` (a value already there,
   * or already gone) counts as done.
   */
  async changeValues(
    dn: string,
    changes: LdapValueChange[],
    tolerate: number[] = [],
  ): Promise<void> {
    this.assertWritable();
    if (!changes.length) return;
    await this.withServiceClient(async (client) => {
      try {
        await client.modify(
          dn,
          changes.map(
            (c) =>
              new Change({
                operation: c.operation,
                modification: new Attribute({
                  type: c.attribute,
                  values: c.values,
                }),
              }),
          ),
        );
      } catch (err) {
        const failure = writeFailure(err);
        if (failure.code === undefined || !tolerate.includes(failure.code)) {
          throw failure;
        }
      }
    });
  }

  /**
   * The groups under `groupsDn` whose name attribute is `name`, with
   * `attributes`. Throws LdapOperationError on failure.
   */
  async findGroups(
    search: LdapGroupSearch & { nameAttr: string; name: string },
  ): Promise<LdapEntry[]> {
    const byName = `(${search.nameAttr}=${escapeLdapFilterValue(search.name)})`;
    const found: LdapEntry[] = [];
    await this.searchGroups(
      {
        groupsDn: search.groupsDn,
        groupObjectClass: search.groupObjectClass,
        groupsFilter: search.groupsFilter
          ? `(&${search.groupsFilter}${byName})`
          : byName,
        attributes: search.attributes,
      },
      (entries) => {
        found.push(...entries);
      },
    );
    return found;
  }

  private assertWritable(): void {
    const problem = writeTransportProblem(this.config);
    if (problem) throw new LdapOperationError('write', problem);
  }

  private async pagedSearch(
    base: string,
    filter: string,
    attributes: string[],
    onPage: (
      entries: Record<string, unknown>[],
      client: LdapClient,
    ) => Promise<void> | void,
  ): Promise<void> {
    await this.withServiceClient(async (client) => {
      const pages = client.searchPaginated(base, {
        scope: 'sub',
        filter,
        attributes,
        explicitBufferAttributes: this.binaryAttributes(),
        paged: {
          pageSize: this.searchConfig.pageSize ?? DEFAULT_PAGE_SIZE,
        },
      });
      for await (const page of pages) {
        await onPage(page.searchEntries, client);
      }
    });
  }

  /** All user attributes, plus the operational ones a sync reads. */
  private userAttributes(): string[] {
    return [
      ...new Set([
        '*',
        this.searchConfig.uuidLdapAttr,
        'memberOf',
        'userAccountControl',
        'msDS-User-Account-Control-Computed',
      ]),
    ];
  }

  /** Attributes read as bytes: AD's objectGUID, when it is the UUID. */
  private binaryAttributes(): string[] {
    return isBinaryGuidAttribute(this.searchConfig.uuidLdapAttr)
      ? [this.searchConfig.uuidLdapAttr]
      : [];
  }

  private baseUserFilter(): string {
    const filter = `(objectClass=${this.searchConfig.userObjectClass})`;
    return this.searchConfig.searchFilter
      ? `(&${filter}${this.searchConfig.searchFilter})`
      : filter;
  }

  private buildUserFilter(username: string): string {
    const base = `(&(objectClass=${this.searchConfig.userObjectClass})(${this.searchConfig.usernameLdapAttr}=${escapeLdapFilterValue(username)}))`;
    if (this.searchConfig.searchFilter) {
      return `(&${base}${this.searchConfig.searchFilter})`;
    }
    return base;
  }

  private buildUuidFilter(uuid: string): string | null {
    const attr = this.searchConfig.uuidLdapAttr;
    const value = isBinaryGuidAttribute(attr)
      ? objectGuidFilterValue(uuid)
      : escapeLdapFilterValue(uuid);
    if (!value) return null;
    return `(&${this.baseUserFilter()}(${attr}=${value}))`;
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

async function readServerInfo(client: LdapClient): Promise<LdapServerInfo> {
  const result = await client.search('', {
    scope: 'base',
    filter: '(objectClass=*)',
    attributes: ['supportedCapabilities', 'supportedExtension'],
  });
  const root = result.searchEntries[0]
    ? toEntry(result.searchEntries[0])
    : { attributes: {} as Record<string, string[]> };
  return {
    activeDirectory: (root.attributes['supportedcapabilities'] ?? []).includes(
      AD_CAPABILITY,
    ),
    passwordModify: (root.attributes['supportedextension'] ?? []).includes(
      PASSWORD_MODIFY_OID,
    ),
  };
}

function toEntry(raw: Record<string, unknown>): LdapEntry {
  const attributes: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (name === 'dn') continue;
    const binaryGuid = isBinaryGuidAttribute(name);
    const values = (Array.isArray(value) ? value : [value])
      .map((v: unknown) => {
        if (typeof v === 'string') return v;
        if (Buffer.isBuffer(v)) {
          return binaryGuid ? decodeObjectGuid(v) : v.toString('utf-8');
        }
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        return undefined;
      })
      .filter((v): v is string => v !== undefined);
    if (values.length) attributes[name.toLowerCase()] = values;
  }
  return { dn: typeof raw['dn'] === 'string' ? raw['dn'] : '', attributes };
}
