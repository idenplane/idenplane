/**
 * SCIM Users Service
 * Implements RFC 7644 Section 3.2 - User Operations
 */

import { emailEquals, writeWithUniqueEmail } from '../users/user-email.js';
import {
  Injectable,
  NotFoundException,
  Logger,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isEmail } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { EventsService } from '../events/events.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { PasswordVerificationService } from '../crypto/password-verification.service.js';
import { PasswordPolicyService } from '../password-policy/password-policy.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { attributeValueProblem } from '../custom-attributes/custom-attributes.service.js';
import {
  normalizeLocaleTag,
  userLocaleProblem,
} from '../theme/i18n.service.js';
import {
  INBOUND_DIRECTIONS,
  mappedExtensionSchemas,
  mappedValues,
  parseMappingSource,
  parseMappingTarget,
  takeExtensionOperations,
  type ActiveScimMapping,
  type ExtensionChanges,
} from './scim-attribute-mappings.js';
import { ScimFilterParserService } from './filter-parser.service.js';
import { canReadGroups } from './scim-access.js';
import {
  ScimException,
  scimBadRequest,
  scimConflict,
  scimLdapFailed,
} from './scim-errors.js';
import {
  LdapWriteService,
  type CreatedLdapEntry,
  type LdapUndo,
  type ProfileChanges,
} from '../user-federation/ldap-write.service.js';
import {
  normalizePagination,
  projectResource,
  scimLocation,
  withoutPassword,
  type ScimProjection,
} from './scim-resource.js';
import {
  applyUserPatch,
  userStateFromResource,
  type ScimUserState,
} from './user-patch.js';
import {
  canonicalJson,
  compactProfile,
  enterpriseToScim,
  readProfile,
  type ScimProfile,
} from './user-profile.js';
import { SCIM_SCHEMAS } from './types/scim.types.js';
import type {
  ScimUser,
  ScimListResponse,
  ScimRealmRef,
  NormalizedScimPatchOperation,
} from './types/scim.types.js';

/**
 * Database user with included relations for SCIM conversion
 */
interface DbUserWithGroups {
  id: string;
  username: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  enabled: boolean;
  scimExternalId?: string | null;
  scimProfile?: unknown;
  createdAt: Date;
  updatedAt: Date;
  userGroups?: Array<{
    group: {
      id: string;
      name: string;
    };
  }>;
}

const WITH_GROUPS = {
  userGroups: {
    include: { group: true },
  },
} as const;

/** The top-level attributes every User response carries. */
const ALWAYS_RETURNED = ['schemas', 'id', 'meta', 'userName'];
const USER_SCHEMA_URNS = [SCIM_SCHEMAS.USER, SCIM_SCHEMAS.ENTERPRISE_USER];

/** What the realm's SCIM attribute mappings change for one request. */
interface MappedChanges {
  /** The user's language, when a mapping sets it. */
  locale?: string;
  /** Custom attribute values to store; `null` removes the value. */
  attributes: Array<{
    attributeId: string;
    /** The attribute's name, as LDAP attribute mappers name it. */
    name: string;
    value: string | null;
  }>;
}

/** A password ready to store: checked against the realm policy, hashed. */
interface PreparedPassword {
  hash: string;
  historyCount: number;
}

@Injectable()
export class ScimUsersService {
  private readonly logger = new Logger(ScimUsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventsService: EventsService,
    private readonly filterParser: ScimFilterParserService,
    private readonly sessions: SessionsService,
    private readonly crypto: CryptoService,
    private readonly passwords: PasswordVerificationService,
    private readonly passwordPolicy: PasswordPolicyService,
    private readonly bruteForce: BruteForceService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
  ) {}

  /**
   * Create a new user (SCIM POST /Users)
   * RFC 7644 Section 3.3
   */
  async create(realm: ScimRealmRef, scimUser: ScimUser): Promise<ScimUser> {
    const body = requireBody(scimUser);
    const username = body['userName'];
    if (typeof username !== 'string' || username.trim() === '') {
      throw scimBadRequest('invalidValue', '"userName" is required');
    }
    const next = userStateFromResource(body, { username, enabled: true });
    const mapped = await this.applyMappings(
      realm,
      await this.inboundMappings(realm.id),
      next,
      { body },
      'create',
    );

    await this.assertUnique(realm.id, null, {
      username: next.username,
      email: next.email,
    });

    // Checked and hashed before anything is written: a password the
    // realm's policy refuses fails the whole create.
    const password =
      next.password === undefined
        ? undefined
        : await this.preparePassword(realm, null, next.password);

    // A realm whose WRITABLE LDAP provider syncs registrations: the entry
    // is created first, with the password (kept only there).
    let entry: CreatedLdapEntry | null;
    try {
      entry =
        (await this.ldapWrite?.createEntry(
          realm.id,
          {
            username: next.username,
            email: next.email,
            firstName: next.firstName,
            lastName: next.lastName,
            custom: Object.fromEntries(
              mapped.attributes.map(({ name, value }) => [name, value]),
            ),
          },
          next.password,
        )) ?? null;
    } catch (err) {
      throw scimLdapFailed(err);
    }
    const localPassword = entry ? undefined : password;

    let user;
    try {
      user = await writeWithUniqueEmail(
        this.prisma,
        realm.id,
        next.email,
        () => scimConflict(`Email '${next.email}' is already in use`),
        (db) =>
          db.user.create({
            data: {
              realmId: realm.id,
              username: next.username,
              email: next.email,
              firstName: next.firstName,
              lastName: next.lastName,
              enabled: next.enabled,
              scimExternalId: next.externalId ?? null,
              scimProfile: profileColumn(next.profile),
              ...(mapped.locale ? { locale: mapped.locale } : {}),
              ...(localPassword
                ? {
                    passwordHash: localPassword.hash,
                    passwordChangedAt: new Date(),
                  }
                : {}),
              ...(entry
                ? {
                    federationLink: entry.federationId,
                    federationExternalId: entry.externalId,
                  }
                : {}),
            },
          }),
      );
    } catch (err) {
      await entry?.undo();
      throw err;
    }

    if (localPassword) {
      await this.passwordPolicy.recordHistory(
        user.id,
        realm.id,
        localPassword.hash,
        localPassword.historyCount,
      );
    }
    await this.writeMappedAttributes(user.id, mapped.attributes);

    // Log SCIM provisioning event
    await this.eventsService.recordAdminEvent({
      realmId: realm.id,
      adminUserId: 'scim',
      operationType: 'CREATE',
      resourceType: 'USER',
      resourcePath: `/scim/v2/Users/${user.id}`,
      representation: { scimUser: withoutPassword(scimUser) },
    });

    this.logger.log(`SCIM: Created user ${user.id} in realm ${realm.id}`);

    return this.toScimUser(user, realm);
  }

  /**
   * Get a user by ID (SCIM GET /Users/{id})
   * RFC 7644 Section 3.4.1
   */
  async findById(
    realm: ScimRealmRef,
    userId: string,
    projection: ScimProjection | string[] = {},
  ): Promise<ScimUser> {
    const user = await this.prisma.user.findFirst({
      where: { id: requireId(userId), realmId: realm.id },
      include: canReadGroups(realm) ? WITH_GROUPS : undefined,
    });

    if (!user) {
      throw new NotFoundException(`User '${userId}' not found`);
    }

    return this.toScimUser(
      user,
      realm,
      Array.isArray(projection) ? { attributes: projection } : projection,
    );
  }

  /**
   * Get all users with pagination and filtering (SCIM GET /Users)
   * RFC 7644 Section 3.4.2
   */
  async findAll(
    realm: ScimRealmRef,
    options: {
      startIndex?: number;
      count?: number;
      filter?: string;
      attributes?: string[];
      excludedAttributes?: string[];
    } = {},
  ): Promise<ScimListResponse<ScimUser>> {
    const { startIndex, count } = normalizePagination(
      options.startIndex,
      options.count,
    );

    // An unsupported or malformed filter is a 400 invalidFilter
    // (RFC 7644 §3.4.2.2), never an empty list: a client that reads "no
    // match" would go on to create a duplicate.
    const where: Record<string, unknown> = options.filter
      ? this.filterParser.toPrismaWhereUser(options.filter, realm.id)
      : { realmId: realm.id };

    const totalResults = await this.prisma.user.count({ where });

    const users =
      count === 0
        ? []
        : await this.prisma.user.findMany({
            where,
            include: canReadGroups(realm) ? WITH_GROUPS : undefined,
            skip: startIndex - 1,
            take: count,
            // id breaks ties, so pages never overlap or skip a user.
            orderBy: [{ username: 'asc' }, { id: 'asc' }],
          });

    return {
      schemas: [SCIM_SCHEMAS.LIST_RESPONSE],
      totalResults,
      startIndex,
      itemsPerPage: users.length,
      Resources: users.map((u) =>
        this.toScimUser(u, realm, {
          attributes: options.attributes,
          excludedAttributes: options.excludedAttributes,
        }),
      ),
    };
  }

  /**
   * Update a user (SCIM PUT /Users/{id})
   * RFC 7644 Section 3.5.1: the body replaces the user. A stored attribute
   * it leaves out is cleared, except `active` (kept, so a PUT that omits it
   * never disables the user) and `password` (write-only: kept unless sent).
   */
  async update(
    realm: ScimRealmRef,
    userId: string,
    scimUser: ScimUser,
    projection: ScimProjection = {},
  ): Promise<ScimUser> {
    const existing = await this.prisma.user.findFirst({
      where: { id: requireId(userId), realmId: realm.id },
    });

    if (!existing) {
      throw new NotFoundException(`User '${userId}' not found`);
    }

    const body = requireBody(scimUser);
    const username = body['userName'];
    if (typeof username !== 'string' || username.trim() === '') {
      throw scimBadRequest('invalidValue', '"userName" is required');
    }
    const next = userStateFromResource(body, {
      username,
      enabled: existing.enabled,
    });
    const mapped = await this.applyMappings(
      realm,
      await this.inboundMappings(realm.id),
      next,
      { body },
      'put',
    );

    await this.write(realm, existing, next, 'put', mapped);
    await this.writeMappedAttributes(existing.id, mapped.attributes);

    await this.eventsService.recordAdminEvent({
      realmId: realm.id,
      adminUserId: 'scim',
      operationType: 'UPDATE',
      resourceType: 'USER',
      resourcePath: `/scim/v2/Users/${userId}`,
      representation: { scimUser: withoutPassword(scimUser) },
    });

    this.logger.log(`SCIM: Updated user ${userId} in realm ${realm.id}`);

    return this.findById(realm, existing.id, projection);
  }

  /**
   * Patch a user (SCIM PATCH /Users/{id})
   * RFC 7644 Section 3.5.2. Every operation is validated before anything
   * is written, so a request applies in full or not at all.
   */
  async patch(
    realm: ScimRealmRef,
    userId: string,
    operations: NormalizedScimPatchOperation[],
    projection: ScimProjection = {},
  ): Promise<ScimUser> {
    const user = await this.prisma.user.findFirst({
      where: { id: requireId(userId), realmId: realm.id },
    });

    if (!user) {
      throw new NotFoundException(`User '${userId}' not found`);
    }

    // Operations on an extension schema a mapping reads only feed the
    // mappings: Idenplane stores nothing else of that schema.
    const mappings = await this.inboundMappings(realm.id);
    const taken = takeExtensionOperations(
      operations,
      mappedExtensionSchemas(mappings),
    );
    const next = applyUserPatch(stateOf(user), taken.operations);
    const mapped = await this.applyMappings(
      realm,
      mappings,
      next,
      { extension: taken.extension },
      'patch',
    );
    await this.write(realm, user, next, 'patch', mapped);
    await this.writeMappedAttributes(user.id, mapped.attributes);

    // Log event
    await this.eventsService.recordAdminEvent({
      realmId: realm.id,
      adminUserId: 'scim',
      operationType: 'PATCH',
      resourceType: 'USER',
      resourcePath: `/scim/v2/Users/${userId}`,
      representation: { operations: withoutPassword(operations) },
    });

    this.logger.log(`SCIM: Patched user ${userId} in realm ${realm.id}`);

    // Return updated user
    return this.findById(realm, userId, projection);
  }

  /**
   * Delete a user (SCIM DELETE /Users/{id})
   * RFC 7644 Section 3.6
   */
  async delete(realm: ScimRealmRef, userId: string): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { id: requireId(userId), realmId: realm.id },
    });

    if (!user) {
      throw new NotFoundException(`User '${userId}' not found`);
    }

    // Instead of hard delete, we disable the user (deprovisioning)
    // This follows SCIM deprovisioning semantics
    await this.prisma.user.update({
      where: { id: user.id },
      data: { enabled: false, federationDisabled: null },
    });
    await this.endSessions(realm, user.id);

    await this.eventsService.recordAdminEvent({
      realmId: realm.id,
      adminUserId: 'scim',
      operationType: 'DELETE',
      resourceType: 'USER',
      resourcePath: `/scim/v2/Users/${userId}`,
      representation: { userId },
    });

    this.logger.log(`SCIM: Deprovisioned user ${userId} in realm ${realm.id}`);
  }

  /**
   * Search users using POST /Users/.search
   * RFC 7644 Section 3.4.3
   */
  async search(
    realm: ScimRealmRef,
    request: {
      filter?: string;
      attributes?: string[];
      excludedAttributes?: string[];
      startIndex?: number;
      count?: number;
    },
  ): Promise<ScimListResponse<ScimUser>> {
    return this.findAll(realm, {
      startIndex: request.startIndex,
      count: request.count,
      filter: request.filter,
      attributes: request.attributes,
      excludedAttributes: request.excludedAttributes,
    });
  }

  /**
   * Writes `next` over `existing`: the changed columns and profile in one
   * update, then the consequences. A new password is checked against the
   * realm's policy and history and hashed before anything is written.
   */
  private async write(
    realm: ScimRealmRef,
    existing: DbUserWithGroups & {
      passwordHash?: string | null;
      passwordAlgorithm?: string | null;
      federationLink?: string | null;
      federationExternalId?: string | null;
      locale?: string | null;
      federationDisabled?: boolean | null;
    },
    next: ScimUserState,
    verb: 'put' | 'patch',
    mapped: MappedChanges = { attributes: [] },
  ): Promise<void> {
    const current = stateOf(existing);
    const data: Prisma.UserUpdateInput = {};
    const { locale } = mapped;
    if (locale !== undefined && locale !== (existing.locale ?? null)) {
      data.locale = locale;
    }
    if (next.username !== current.username) data.username = next.username;
    if (next.email !== current.email) data.email = next.email;
    if (next.firstName !== current.firstName) data.firstName = next.firstName;
    if (next.lastName !== current.lastName) data.lastName = next.lastName;
    if (next.enabled !== current.enabled) data.enabled = next.enabled;
    if (next.activeSpecified && existing.federationDisabled) {
      data.federationDisabled = null;
    }
    if ((next.externalId ?? null) !== (current.externalId ?? null)) {
      data.scimExternalId = next.externalId ?? null;
    }
    const profile = compactProfile(next.profile ?? {});
    if (
      // Compared key-order-insensitively: PostgreSQL's JSONB returns keys
      // in its own order, so an unchanged profile must not read as changed.
      canonicalJson(profile) !==
      canonicalJson(compactProfile(current.profile ?? {}))
    ) {
      data.scimProfile = profile
        ? (profile as Prisma.InputJsonValue)
        : Prisma.DbNull;
    }

    if (data.username !== undefined || data.email !== undefined) {
      await this.assertUnique(
        realm.id,
        existing.id,
        { username: next.username, email: next.email },
        existing,
      );
    }

    // A user of a WRITABLE LDAP provider: the password goes to LDAP.
    const ldapPassword =
      next.password === undefined
        ? null
        : await this.ldapPassword(realm, existing, next.password);
    const password =
      next.password === undefined || ldapPassword !== null
        ? undefined
        : await this.preparePassword(realm, existing, next.password, verb);
    if (password) {
      data.passwordHash = password.hash;
      data.passwordChangedAt = new Date();
    }

    // LDAP first: the password, a rename where the provider syncs
    // registrations, then the changed values the provider's attribute
    // mappers map (names, email, mapped custom attributes), as the admin
    // API writes them. If LDAP refuses, nothing changes here (a rename
    // already made is undone).
    let renamed: LdapUndo | null = null;
    if (existing.federationLink && this.ldapWrite) {
      const ref = {
        id: existing.id,
        username: existing.username,
        federationLink: existing.federationLink,
        federationExternalId: existing.federationExternalId ?? null,
      };
      const fields: NonNullable<ProfileChanges['fields']> = {};
      for (const key of ['email', 'firstName', 'lastName'] as const) {
        if (data[key] !== undefined) fields[key] = next[key];
      }
      const custom = await this.changedAttributes(
        existing.id,
        mapped.attributes,
      );
      try {
        if (ldapPassword) await this.ldapWrite.writePassword(ref, ldapPassword);
        if (data.username !== undefined) {
          renamed = await this.ldapWrite.renameEntry(ref, next.username);
        }
        if (Object.keys(fields).length || Object.keys(custom).length) {
          await this.ldapWrite.writeProfile(
            renamed ? { ...ref, username: next.username } : ref,
            { fields, custom },
          );
        }
      } catch (err) {
        await renamed?.undo();
        throw scimLdapFailed(err);
      }
    }

    if (Object.keys(data).length > 0) {
      try {
        await writeWithUniqueEmail(
          this.prisma,
          realm.id,
          data.email !== undefined ? next.email : undefined,
          () => scimConflict(`Email '${next.email}' is already in use`),
          (db) => db.user.update({ where: { id: existing.id }, data }),
          existing.id,
        );
      } catch (err) {
        await renamed?.undo();
        throw err;
      }
    }

    // A deactivated user, or one whose password was set, is signed out
    // everywhere (as the admin API's reset-password and disable do).
    if ((current.enabled && !next.enabled) || password || ldapPassword) {
      await this.endSessions(realm, existing.id);
    }
    if (ldapPassword) {
      await this.bruteForce.resetFailures(realm.id, existing.id);
    }
    if (password) {
      await this.bruteForce.resetFailures(realm.id, existing.id);
      // The replaced hash joins the history if it was not in it yet (an
      // imported password, say), as for the admin API's reset-password.
      await this.passwordPolicy.recordHistory(
        existing.id,
        realm.id,
        password.hash,
        password.historyCount,
        existing.passwordHash
          ? {
              passwordHash: existing.passwordHash,
              passwordAlgorithm: existing.passwordAlgorithm ?? null,
            }
          : null,
      );
    }
  }

  /**
   * A password set through SCIM for a user of a WRITABLE LDAP provider,
   * to be set in LDAP (the only place it is checked; the directory keeps
   * its history): checked against the realm's policy. Undefined when it is
   * the user's current password (a bind as them succeeds: Okta sends it on
   * every update); null when the user's provider is not WRITABLE, for
   * `preparePassword` to refuse.
   */
  private async ldapPassword(
    realmRef: ScimRealmRef,
    user: {
      id: string;
      username: string;
      federationLink?: string | null;
      federationExternalId?: string | null;
    },
    password: string,
  ): Promise<string | undefined | null> {
    if (!user.federationLink || !this.ldapWrite) return null;
    const ref = {
      id: user.id,
      username: user.username,
      federationLink: user.federationLink,
      federationExternalId: user.federationExternalId ?? null,
    };
    if (!(await this.ldapWrite.writableProvider(ref))) return null;
    if (await this.ldapWrite.verifyPassword(ref, password)) return undefined;
    const realm = await this.prisma.realm.findUnique({
      where: { id: realmRef.id },
    });
    if (!realm) throw new NotFoundException('Realm not found');
    const validation = await this.passwordPolicy.validate(realm, password);
    if (!validation.valid) {
      throw scimBadRequest(
        'invalidValue',
        `The password does not meet the realm's policy: ${validation.errors.join('. ')}`,
      );
    }
    return password;
  }

  /**
   * The realm's SCIM attribute mappings that apply when SCIM writes a user:
   * enabled `User` mappings whose direction is inbound or bidirectional. A
   * stored mapping that is not valid (saved before 0.26.0 checked them) is
   * skipped with a warning rather than failing every request.
   */
  private async inboundMappings(realmId: string): Promise<ActiveScimMapping[]> {
    const rows = await this.prisma.scimAttributeMapping.findMany({
      where: {
        realmId,
        resourceType: 'User',
        enabled: true,
        direction: { in: INBOUND_DIRECTIONS },
      },
      orderBy: { createdAt: 'asc' },
    });
    const mappings: ActiveScimMapping[] = [];
    for (const row of rows) {
      const source = parseMappingSource(row.scimAttribute);
      const target = parseMappingTarget(row.idenplaneAttribute);
      if (!source.ok || !target) {
        this.logger.warn(
          `SCIM: attribute mapping ${row.id} is not valid and is ignored`,
        );
        continue;
      }
      mappings.push({
        id: row.id,
        scimAttribute: row.scimAttribute,
        source: source.source,
        target,
      });
    }
    return mappings;
  }

  /**
   * Applies the mappings to `next` (firstName, lastName, email) and returns
   * the other changes (locale, custom attributes), every value checked
   * before anything is written: a value the target refuses fails the whole
   * request with 400 `invalidValue`.
   *
   * A mapping to a user field sets it when the SCIM attribute has a value
   * and leaves it as the standard attributes set it otherwise. A mapping to
   * a custom attribute stores the value; when the attribute has none, a PUT
   * or PATCH removes the stored value (the SCIM client owns it).
   */
  private async applyMappings(
    realm: ScimRealmRef,
    mappings: ActiveScimMapping[],
    next: ScimUserState,
    source: { body?: Record<string, unknown>; extension?: ExtensionChanges },
    verb: 'create' | 'put' | 'patch',
  ): Promise<MappedChanges> {
    const changes: MappedChanges = { attributes: [] };
    if (mappings.length === 0) return changes;

    const values = mappedValues(mappings, {
      resource: this.resourceOf(realm, next),
      ...source,
    });
    const names = [
      ...new Set(
        mappings.flatMap((m) =>
          m.target.kind === 'attribute' ? [m.target.name] : [],
        ),
      ),
    ];
    const attributes =
      names.length === 0
        ? []
        : await this.prisma.customAttribute.findMany({
            where: { realmId: realm.id, name: { in: names } },
          });
    const attributeByName = new Map(attributes.map((a) => [a.name, a]));
    const attributeValues = new Map<
      string,
      { name: string; value: string | null }
    >();
    let localeRealm:
      { defaultLocale: string; supportedLocales: string[] } | null | undefined;

    for (const { mapping, value } of values) {
      if (value === undefined) continue;
      const { target } = mapping;
      if (target.kind === 'attribute') {
        const attribute = attributeByName.get(target.name);
        if (!attribute) {
          this.logger.warn(
            `SCIM: attribute mapping ${mapping.id} names the custom attribute '${target.name}', which the realm does not have; ignored`,
          );
          continue;
        }
        if (value === null) {
          if (verb !== 'create') {
            attributeValues.set(attribute.id, { name: attribute.name, value });
          }
          continue;
        }
        const problem = attributeValueProblem(
          attribute.type,
          value,
          attribute.displayName,
          attribute.options as string[] | null,
        );
        if (problem) {
          throw scimBadRequest(
            'invalidValue',
            `"${mapping.scimAttribute}" (mapped to ${target.name}): ${problem}`,
          );
        }
        attributeValues.set(attribute.id, { name: attribute.name, value });
        continue;
      }
      if (value === null) continue;
      switch (target.field) {
        case 'firstName':
        case 'lastName':
          next[target.field] = value;
          break;
        case 'email':
          if (!isEmail(value)) {
            throw scimBadRequest(
              'invalidValue',
              `"${mapping.scimAttribute}" is mapped to email, but its value is not an email address`,
            );
          }
          next.email = value;
          break;
        case 'locale': {
          localeRealm ??= await this.prisma.realm.findUnique({
            where: { id: realm.id },
            select: { defaultLocale: true, supportedLocales: true },
          });
          const locale = normalizeLocaleTag(value);
          const problem = locale
            ? userLocaleProblem(locale, localeRealm)
            : `'${value.slice(0, 35)}' is not a language Idenplane has`;
          if (problem !== null || locale === null) {
            throw scimBadRequest(
              'invalidValue',
              `"${mapping.scimAttribute}" (mapped to locale): ${problem}`,
            );
          }
          changes.locale = locale;
          break;
        }
      }
    }
    changes.attributes = [...attributeValues].map(
      ([attributeId, { name, value }]) => ({ attributeId, name, value }),
    );
    return changes;
  }

  /**
   * The mapped custom attribute values that differ from the user's stored
   * ones, by attribute name (null removes one): what LDAP is sent.
   */
  private async changedAttributes(
    userId: string,
    attributes: MappedChanges['attributes'],
  ): Promise<Record<string, string | null>> {
    if (attributes.length === 0) return {};
    const stored = await this.prisma.userAttribute.findMany({
      where: {
        userId,
        attributeId: { in: attributes.map((a) => a.attributeId) },
      },
      select: { attributeId: true, value: true },
    });
    const current = new Map(stored.map((a) => [a.attributeId, a.value]));
    const changed: Record<string, string | null> = {};
    for (const { attributeId, name, value } of attributes) {
      if ((current.get(attributeId) ?? null) !== value) changed[name] = value;
    }
    return changed;
  }

  /** Stores (or, for null, removes) the custom attribute values mapped. */
  private async writeMappedAttributes(
    userId: string,
    attributes: MappedChanges['attributes'],
  ): Promise<void> {
    if (attributes.length === 0) return;
    await this.prisma.$transaction(
      attributes.map(({ attributeId, value }) =>
        value === null
          ? this.prisma.userAttribute.deleteMany({
              where: { userId, attributeId },
            })
          : this.prisma.userAttribute.upsert({
              where: { userId_attributeId: { userId, attributeId } },
              create: { userId, attributeId, value },
              update: { value },
            }),
      ),
    );
  }

  /** `state` as SCIM returns a user: what mappings read. */
  private resourceOf(
    realm: ScimRealmRef,
    state: ScimUserState,
  ): Record<string, unknown> {
    return this.toScimUser(
      {
        id: '',
        username: state.username,
        email: state.email,
        firstName: state.firstName,
        lastName: state.lastName,
        enabled: state.enabled,
        scimExternalId: state.externalId ?? null,
        scimProfile: compactProfile(state.profile ?? {}),
        createdAt: new Date(0),
        updatedAt: new Date(0),
      },
      realm,
    ) as unknown as Record<string, unknown>;
  }

  /**
   * A password set through SCIM, checked as the admin API checks one: the
   * realm's policy, then its history (`passwordHistoryCount`). A failure is
   * a 400 `invalidValue` naming the rule, never echoing the password.
   *
   * Returns undefined when it is the user's current password: Okta, with
   * password sync on, sends the password again on every update, and that
   * must neither fail the history check nor sign the user out.
   *
   * A user federated from a READ_ONLY LDAP provider (`federationLink`;
   * a WRITABLE one's password goes to LDAP, see `ldapPassword`) signs in
   * against the directory; storing a local hash would silently move them
   * to local password sign-in. So a PATCH that sets their password is
   * refused with 400 `mutability`, before anything is written. In a PUT
   * the password is dropped instead and the rest applied: a PUT is the
   * client's whole representation of the user, and a client that syncs
   * passwords (Okta) includes it in every profile update, which would
   * otherwise fail every update of every federated user.
   */
  private async preparePassword(
    realmRef: ScimRealmRef,
    user: {
      id: string;
      passwordHash?: string | null;
      passwordAlgorithm?: string | null;
      federationLink?: string | null;
    } | null,
    password: string,
    verb: 'create' | 'put' | 'patch' = 'create',
  ): Promise<PreparedPassword | undefined> {
    const realm = await this.prisma.realm.findUnique({
      where: { id: realmRef.id },
    });
    if (!realm) throw new NotFoundException('Realm not found');

    if (user?.passwordHash) {
      const { valid } = await this.passwords.check(
        {
          passwordHash: user.passwordHash,
          passwordAlgorithm: user.passwordAlgorithm ?? null,
        },
        password,
      );
      if (valid) return undefined;
    }

    if (user?.federationLink) {
      if (verb === 'put') {
        this.logger.warn(
          `SCIM: ignored the password in a PUT for federated user ${user.id}; its password is managed by the user federation`,
        );
        return undefined;
      }
      throw new ScimException(
        400,
        'mutability',
        "The user's password is managed by the user federation (LDAP) and cannot be set through SCIM",
      );
    }

    const validation = await this.passwordPolicy.validate(realm, password);
    if (!validation.valid) {
      throw scimBadRequest(
        'invalidValue',
        `The password does not meet the realm's policy: ${validation.errors.join('. ')}`,
      );
    }
    if (user && realm.passwordHistoryCount > 0) {
      const reused = await this.passwordPolicy.checkHistory(
        user.id,
        realm.id,
        password,
        realm.passwordHistoryCount,
      );
      if (reused) {
        throw scimBadRequest(
          'invalidValue',
          'The password was used recently; the realm does not allow reusing it',
        );
      }
    }
    return {
      hash: await this.crypto.hashPassword(password),
      historyCount: realm.passwordHistoryCount,
    };
  }

  /**
   * A deactivated or deprovisioned user is signed out everywhere: every
   * session ends and its refresh tokens are revoked, through the same code
   * as the admin API's "sign out all sessions". Access tokens already
   * issued stop passing introspection and userinfo because the user is
   * disabled.
   */
  private async endSessions(realm: ScimRealmRef, userId: string) {
    await this.sessions.revokeAllUserSessions(realm, userId);
  }

  /**
   * 409 uniqueness when userName or email is taken by another user.
   * Compared case-insensitively, as the `userName eq` lookup clients make
   * before a create is: two users that differ only in case would make that
   * lookup return two results, which Entra ID and Okta treat as an error.
   */
  private async assertUnique(
    realmId: string,
    userId: string | null,
    next: { username: string; email: string | null },
    existing?: { username: string; email: string | null },
  ): Promise<void> {
    const notSelf = userId ? { NOT: { id: userId } } : {};
    if (!existing || next.username !== existing.username) {
      const taken = await this.prisma.user.findFirst({
        where: {
          realmId,
          username: { equals: next.username, mode: 'insensitive' },
          ...notSelf,
        },
        select: { id: true },
      });
      if (taken) {
        throw scimConflict(`User '${next.username}' already exists`);
      }
    }
    if (next.email && (!existing || next.email !== existing.email)) {
      const taken = await this.prisma.user.findFirst({
        where: {
          realmId,
          email: emailEquals(next.email),
          ...notSelf,
        },
        select: { id: true },
      });
      if (taken) {
        throw scimConflict(`Email '${next.email}' is already in use`);
      }
    }
  }

  /**
   * Convert database user to SCIM User format
   */
  private toScimUser(
    user: DbUserWithGroups,
    realm: ScimRealmRef,
    projection: ScimProjection = {},
  ): ScimUser {
    const profile = readProfile(user.scimProfile);
    const formatted = [user.firstName, user.lastName].filter(Boolean).join(' ');
    const enterprise = enterpriseToScim(profile.enterprise);
    const scimUser: ScimUser = {
      schemas: enterprise
        ? [SCIM_SCHEMAS.USER, SCIM_SCHEMAS.ENTERPRISE_USER]
        : [SCIM_SCHEMAS.USER],
      id: user.id,
      ...(user.scimExternalId ? { externalId: user.scimExternalId } : {}),
      userName: user.username,
      name: {
        givenName: user.firstName ?? undefined,
        familyName: user.lastName ?? undefined,
        ...profile.name,
        formatted: profile.name?.formatted ?? (formatted || undefined),
      },
      displayName: profile.displayName ?? (formatted || undefined),
      nickName: profile.nickName,
      profileUrl: profile.profileUrl,
      title: profile.title,
      userType: profile.userType,
      preferredLanguage: profile.preferredLanguage,
      locale: profile.locale,
      timezone: profile.timezone,
      active: user.enabled,
      emails: user.email
        ? [{ value: user.email, type: 'work', primary: true }]
        : [],
      ...(profile.phoneNumbers
        ? {
            phoneNumbers:
              profile.phoneNumbers as unknown as ScimUser['phoneNumbers'],
          }
        : {}),
      ...(profile.addresses ? { addresses: profile.addresses } : {}),
      ...(enterprise ? { [SCIM_SCHEMAS.ENTERPRISE_USER]: enterprise } : {}),
      meta: {
        resourceType: 'User',
        created: user.createdAt?.toISOString(),
        lastModified: user.updatedAt?.toISOString(),
        location: scimLocation(realm, 'Users', user.id),
      },
    };

    // Add groups if available
    if (canReadGroups(realm) && user.userGroups?.length) {
      scimUser.groups = user.userGroups.map((ug) => ({
        value: ug.group.id,
        display: ug.group.name,
        type: 'direct',
        $ref: scimLocation(realm, 'Groups', ug.group.id),
      }));
    }

    return projectResource(
      dropUndefined(scimUser),
      projection,
      USER_SCHEMA_URNS,
      ALWAYS_RETURNED,
    );
  }
}

/** The SCIM-writable state of a stored user. */
function stateOf(user: DbUserWithGroups): ScimUserState {
  return {
    username: user.username,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    enabled: user.enabled,
    externalId: user.scimExternalId ?? null,
    profile: readProfile(user.scimProfile),
  };
}

function profileColumn(
  profile: ScimProfile | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  const compact = compactProfile(profile ?? {});
  return compact ? (compact as Prisma.InputJsonValue) : Prisma.DbNull;
}

function requireBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw scimBadRequest('invalidSyntax', 'The request body must be an object');
  }
  return body as Record<string, unknown>;
}

/** Leaves out attributes with no value, as SCIM responses do. */
function dropUndefined<T extends object>(resource: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(resource)) {
    if (value === undefined) continue;
    out[key] =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? dropUndefined(value as object)
        : value;
  }
  return out as T;
}

/** A missing id would make `findFirst` match any user of the realm. */
function requireId(id: string | undefined): string {
  if (typeof id !== 'string' || id === '') {
    throw new NotFoundException('A user id is required');
  }
  return id;
}
