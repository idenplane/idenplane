import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';
import {
  keycloakClientSigningAlgorithms,
  keycloakSigningAlgorithms,
} from './keycloak-signing-algorithms.js';
import type {
  KeycloakRealmExport,
  KeycloakIdentityProviderMapper,
  KeycloakClient,
  KeycloakGroup,
  KeycloakRole,
  KeycloakUser,
} from './keycloak-types.js';
import { ImportUserCollisions } from './import-user-collisions.js';
import { createEmptyReport, type MigrationReport } from './migration-report.js';
import { GROUP_MEMBERSHIP_MAPPER_TYPE } from '../scopes/group-membership-claim.js';
import { REALM_ROLE_MAPPER_TYPE } from '../scopes/protocol-mapper.executor.js';
import { keycloakPassword } from './password-import.js';
import type { Prisma } from '@prisma/client';
import { idpSecrets } from '../identity-providers/idp-secrets.js';
import {
  idpCreateData,
  planIdpImport,
  reportIdpPlan,
  type IdpImportPlan,
} from './idp-import.js';
import { REALM_BRUTE_FORCE_DEFAULTS } from '../realms/realm-security-defaults.js';
import { wildcardRedirectUris } from '../common/redirect-uri.utils.js';
import {
  CLIENT_SCOPE_NAME_RULE,
  isBuiltInScope,
  isValidClientScopeName,
} from '../scopes/scope-names.js';
import { keycloakClientAuth } from './keycloak-client-auth.js';
import {
  keycloakHomeUrl,
  keycloakRegistrationPolicy,
  keycloakTokenExchange,
} from './keycloak-client-registration.js';
import { keycloakSamlServiceProvider } from './keycloak-saml-clients.js';
import {
  normalizeLocaleTag,
  userLocaleProblem,
} from '../theme/i18n.service.js';
import { wouldCreateCycle } from '../roles/effective-roles.js';
import { keycloakIdpMappers } from './keycloak-idp-mappers.js';
import { checkIdpMapper } from '../identity-providers/idp-mappers.js';
import { resolveMapperTarget } from '../identity-providers/idp-mapper-targets.js';
import { keycloakOtp } from './keycloak-credentials.js';
import { keycloakSecondFactors } from './keycloak-second-factors.js';
import { parRequestUriLifespan } from '../oauth/par.service.js';
import { totpSecret } from '../mfa/totp-secret.js';
import {
  KEYCLOAK_USER_STORAGE,
  keycloakLdapProviders,
} from './keycloak-ldap.js';
import { federationSecrets } from '../user-federation/federation-secrets.js';

type PrismaTx = Prisma.TransactionClient;

const IMPORT_TRANSACTION_OPTIONS = { timeout: 600_000, maxWait: 120_000 };

/** A role named in a Keycloak export: a realm role, or a client's. */
interface KeycloakRoleRef {
  clientId: string | null;
  name: string;
}

const roleLabel = (r: KeycloakRoleRef) =>
  r.clientId ? `${r.clientId}/${r.name}` : r.name;

/** Realm roles and client roles of a Keycloak `realmRoles`/`clientRoles` pair. */
function keycloakRoleRefs(
  realmRoles: string[] | undefined,
  clientRoles: Record<string, string[]> | undefined,
): KeycloakRoleRef[] {
  return [
    ...(realmRoles ?? []).map((name) => ({ clientId: null, name })),
    ...Object.entries(clientRoles ?? {}).flatMap(([clientId, names]) =>
      (names ?? []).map((name) => ({ clientId, name })),
    ),
  ];
}

export interface KeycloakImportOptions {
  dryRun: boolean;
  targetRealm?: string;
}

/**
 * Keycloak's remember-me settings in Idenplane's terms. Keycloak offers
 * "remember me" only where the realm's `rememberMe` is on, so a realm with
 * it off gets a lifespan of 0 (off). Keycloak's lifespan of 0 means "as long
 * as a normal session" with a persistent cookie; the closest here is the
 * normal lifespan (`ssoSessionMaxLifespan`). Without either field the
 * realm keeps Idenplane's default lifespan. The idle timeout means the same
 * in both (0 = the realm's idle timeout), raised to the minimum of 60.
 */
function keycloakRememberMe(data: KeycloakRealmExport): {
  ssoSessionMaxLifespanRememberMe?: number;
  ssoSessionIdleTimeoutRememberMe: number;
} {
  const idle = data.ssoSessionIdleTimeoutRememberMe
    ? Math.max(60, data.ssoSessionIdleTimeoutRememberMe)
    : 0;
  const lifespan = data.ssoSessionMaxLifespanRememberMe ?? 0;
  if (data.rememberMe === false) {
    return {
      ssoSessionMaxLifespanRememberMe: 0,
      ssoSessionIdleTimeoutRememberMe: idle,
    };
  }
  if (lifespan > 0) {
    return {
      ssoSessionMaxLifespanRememberMe: lifespan,
      ssoSessionIdleTimeoutRememberMe: idle,
    };
  }
  if (data.rememberMe === true) {
    return {
      ssoSessionMaxLifespanRememberMe: data.ssoSessionMaxLifespan ?? 1800,
      ssoSessionIdleTimeoutRememberMe: idle,
    };
  }
  return { ssoSessionIdleTimeoutRememberMe: idle };
}

/**
 * Keycloak's `parRequestUriLifespan` (a realm attribute, in seconds), held
 * to the range Idenplane allows. Absent or not a number, the realm keeps the
 * default.
 */
export function keycloakParLifespan(data: KeycloakRealmExport): {
  parRequestUriLifespan?: number;
} {
  const raw =
    data.parRequestUriLifespan ?? data.attributes?.['parRequestUriLifespan'];
  const value = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return {};
  }
  return {
    parRequestUriLifespan: parRequestUriLifespan({
      parRequestUriLifespan: value,
    }),
  };
}

/**
 * Keycloak's localization settings in Idenplane's terms, keeping only the
 * languages Idenplane bundles. With internationalization off, Keycloak
 * shows one language (the default locale, else English): the realm gets
 * just that one. With it on and none of its locales bundled, the realm
 * keeps Idenplane's default (every bundled language). `dropped` lists the
 * locales that are not bundled.
 */
export function keycloakLocales(data: KeycloakRealmExport): {
  settings: { defaultLocale?: string; supportedLocales?: string[] };
  dropped: string[];
} {
  const defaultLocale = data.defaultLocale
    ? (normalizeLocaleTag(data.defaultLocale) ?? undefined)
    : undefined;
  if (!data.internationalizationEnabled) {
    if (data.internationalizationEnabled === undefined && !defaultLocale) {
      return { settings: {}, dropped: [] };
    }
    const only = defaultLocale ?? 'en';
    return {
      settings: { defaultLocale: only, supportedLocales: [only] },
      dropped: [],
    };
  }
  const supported: string[] = [];
  const dropped: string[] = [];
  for (const tag of data.supportedLocales ?? []) {
    const locale = normalizeLocaleTag(tag);
    if (!locale) dropped.push(tag);
    else if (!supported.includes(locale)) supported.push(locale);
  }
  return {
    settings: {
      ...(defaultLocale ? { defaultLocale } : {}),
      ...(supported.length ? { supportedLocales: supported } : {}),
    },
    dropped,
  };
}

@Injectable()
export class KeycloakImporterService {
  private readonly logger = new Logger(KeycloakImporterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    // Optional so the importer also works where JwkService is not provided
    // (unit tests); it has no dependencies of its own.
    @Optional() private readonly jwk: JwkService = new JwkService(),
  ) {}

  async importRealm(
    data: KeycloakRealmExport,
    options: KeycloakImportOptions,
  ): Promise<MigrationReport> {
    const report = createEmptyReport('keycloak', options.dryRun);
    // data.realm must be a string (the Keycloak export JSON "realm" field).
    // Guard against callers that pass a raw JSON object where a string is
    // expected — e.g. if the entire realm config object is accidentally used
    // instead of just its "realm" (name) property.
    const exportRealmName =
      typeof data.realm === 'string'
        ? data.realm
        : (((data.realm as unknown as Record<string, unknown>)['realm'] as
            string | undefined) ?? String(data.realm));
    const realmName = options.targetRealm ?? exportRealmName;

    try {
      if (options.dryRun) {
        // Dry-run: simulate without writing — no transaction needed.
        const realmId = await this.importRealmEntity(
          data,
          realmName,
          report,
          true,
        );
        await this.importRoles(data, realmId, report, true);
        await this.importGroups(data.groups ?? [], realmId, null, report, true);
        await this.importClientScopes(data, realmId, report, true);
        await this.importClients(data, realmId, report, true);
        await this.importClientRoles(data, realmId, report, true);
        const users = new Map<KeycloakUser, string | null>();
        const federations = await this.importUserFederations(
          data,
          realmId,
          report,
          true,
        );
        await this.importUsers(data, realmId, report, true, undefined, {
          users,
          federations,
        });
        const aliases = await this.importIdentityProviders(
          data,
          { id: realmId, name: realmName },
          report,
          true,
        );
        await this.importFederatedIdentities(
          data,
          realmId,
          { users, aliases },
          report,
          true,
        );
      } else {
        // Real import: wrap every write in a single transaction so that any
        // failure causes a full rollback, preventing partial/corrupt data.
        await this.prisma.$transaction(async (tx) => {
          const realmId = await this.importRealmEntity(
            data,
            realmName,
            report,
            false,
            tx,
          );
          await this.importRoles(data, realmId, report, false, tx);
          const groupIds = new Map<string, string>();
          await this.importGroups(
            data.groups ?? [],
            realmId,
            null,
            report,
            false,
            tx,
            groupIds,
          );
          await this.importClientScopes(data, realmId, report, false, tx);
          await this.importClients(data, realmId, report, false, tx);
          await this.importClientRoles(data, realmId, report, false, tx);
          const findRole = this.roleFinder(tx, realmId);
          await this.importCompositeRoles(data, findRole, report, tx);
          await this.importGroupRoles(
            data.groups ?? [],
            '',
            groupIds,
            findRole,
            report,
            tx,
          );
          const users = new Map<KeycloakUser, string | null>();
          const federations = await this.importUserFederations(
            data,
            realmId,
            report,
            false,
            tx,
          );
          await this.importUsers(data, realmId, report, false, tx, {
            groupIds,
            findRole,
            users,
            federations,
          });
          const aliases = await this.importIdentityProviders(
            data,
            { id: realmId, name: realmName },
            report,
            false,
            tx,
          );
          await this.importFederatedIdentities(
            data,
            realmId,
            { users, aliases },
            report,
            false,
            tx,
          );
        }, IMPORT_TRANSACTION_OPTIONS);
      }
    } catch (error: unknown) {
      for (const stats of Object.values(report.summary)) stats.created = 0;
      const failure = report.errors[0] ?? {
        entity: 'realm',
        name: realmName,
        error: error instanceof Error ? error.message : String(error),
      };
      if (!report.errors.length) report.errors.push(failure);
      report.warnings.push({
        entity: failure.entity,
        message: options.dryRun
          ? `Import would stop at ${failure.entity} '${failure.name}' and roll back all changes.`
          : `Import stopped at ${failure.entity} '${failure.name}' and rolled back all changes.`,
      });
    }

    report.completedAt = new Date();
    return report;
  }

  private async importRealmEntity(
    data: KeycloakRealmExport,
    realmName: string,
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<string> {
    const db = tx ?? this.prisma;
    try {
      const existing = await db.realm.findUnique({
        where: { name: realmName },
      });
      if (existing) {
        report.summary.realms.skipped++;
        report.warnings.push({
          entity: 'realm',
          message: `Realm '${realmName}' already exists, using existing`,
        });
        return existing.id;
      }

      const locales = keycloakLocales(data);
      if (locales.dropped.length) {
        report.warnings.push({
          entity: 'realm',
          message: `Locales not available in Idenplane were left out: ${locales.dropped.join(', ')}`,
        });
      }
      const registration = keycloakRegistrationPolicy(data);
      if (registration.warning) {
        report.warnings.push({
          entity: 'realm',
          message: registration.warning,
        });
      }
      const secondFactors = keycloakSecondFactors(data);
      for (const message of secondFactors.warnings) {
        report.warnings.push({ entity: 'realm', message });
      }
      // Keycloak's keys stay with Keycloak: the realm gets new ones, of
      // RS256 and of every algorithm the realm and its clients sign with.
      const signing = keycloakSigningAlgorithms(data);
      for (const message of signing.warnings) {
        report.warnings.push({ entity: 'realm', message });
      }
      if (dryRun) {
        report.summary.realms.created++;
        return 'dry-run-realm-id';
      }

      const keyPairs = [];
      for (const algorithm of signing.algorithms) {
        keyPairs.push(await this.jwk.generateKeyPair(algorithm));
      }
      const realm = await db.realm.create({
        data: {
          name: realmName,
          ...(signing.defaultSigningAlg
            ? { defaultSigningAlg: signing.defaultSigningAlg }
            : {}),
          signingKeys: {
            create: keyPairs.map((keyPair) =>
              signingKeySecrets.createData(this.crypto, keyPair),
            ),
          },
          ...registration.settings,
          // WebAuthn and email codes as second factors, from the browser
          // flow; off where Keycloak has no equivalent, as in a realm that
          // existed before them.
          ...secondFactors.settings,
          displayName: data.displayName,
          enabled: data.enabled ?? true,
          registrationAllowed: data.registrationAllowed ?? false,
          accessTokenLifespan: data.accessTokenLifespan ?? 300,
          refreshTokenLifespan: data.ssoSessionMaxLifespan ?? 1800,
          // Keycloak's idle timeout carries over as is (its exports always
          // set it, 1800 by default), raised to Idenplane's minimum of 60.
          // Absent or 0, it stays off.
          ssoSessionIdleTimeout: data.ssoSessionIdleTimeout
            ? Math.max(60, data.ssoSessionIdleTimeout)
            : 0,
          ...keycloakRememberMe(data),
          ...keycloakParLifespan(data),
          ...locales.settings,
          ...(data.smtpServer?.host && {
            smtpHost: data.smtpServer.host,
            smtpPort: parseInt(data.smtpServer.port ?? '587', 10),
            smtpFrom: data.smtpServer.from,
            smtpUser: data.smtpServer.user,
            smtpPassword: data.smtpServer.password,
            smtpSsl: data.smtpServer.ssl === 'true',
          }),
          // Keycloak exports always carry bruteForceProtected; an explicit
          // false is kept. Absent, the realm gets Idenplane's secure default.
          ...(data.bruteForceProtected === false
            ? { bruteForceEnabled: false }
            : {
                bruteForceEnabled: REALM_BRUTE_FORCE_DEFAULTS.bruteForceEnabled,
                maxLoginFailures:
                  data.failureFactor ??
                  REALM_BRUTE_FORCE_DEFAULTS.maxLoginFailures,
              }),
        },
      });

      report.summary.realms.created++;
      return realm.id;
    } catch (error: unknown) {
      report.summary.realms.failed++;
      report.errors.push({
        entity: 'realm',
        name: realmName,
        error: (error as Error).message,
      });
      throw error;
    }
  }

  private async importRoles(
    data: KeycloakRealmExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    for (const role of data.roles?.realm ?? []) {
      const sourceRealmName =
        typeof data.realm === 'string'
          ? data.realm
          : (((data.realm as unknown as Record<string, unknown>)['realm'] as
              string | undefined) ?? String(data.realm));
      if (
        [
          'offline_access',
          'uma_authorization',
          'default-roles-' + sourceRealmName,
        ].includes(role.name)
      ) {
        continue; // Skip Keycloak built-in roles
      }
      try {
        const existing = await db.role.findFirst({
          where: { realmId, name: role.name, clientId: null },
        });
        if (existing) {
          report.summary.roles.skipped++;
          continue;
        }
        if (!dryRun) {
          await db.role.create({
            data: { realmId, name: role.name, description: role.description },
          });
        }
        report.summary.roles.created++;
      } catch (error: unknown) {
        report.summary.roles.failed++;
        report.errors.push({
          entity: 'role',
          name: role.name,
          error: (error as Error).message,
        });
        throw error;
      }
    }
  }

  /**
   * Keycloak groups, recursively. `groupIds` collects each group's id by its
   * Keycloak path (`/parent/child`), for the role mappings and memberships.
   */
  private async importGroups(
    groups: KeycloakGroup[],
    realmId: string,
    parentId: string | null,
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
    groupIds?: Map<string, string>,
    parentPath = '',
  ): Promise<void> {
    const db = tx ?? this.prisma;
    for (const group of groups) {
      const path = `${parentPath}/${group.name}`;
      try {
        const existing = await db.group.findFirst({
          where: { realmId, name: group.name, parentId },
        });
        if (existing) {
          report.summary.groups.skipped++;
          groupIds?.set(path, existing.id);
          if (group.subGroups?.length) {
            await this.importGroups(
              group.subGroups,
              realmId,
              existing.id,
              report,
              dryRun,
              tx,
              groupIds,
              path,
            );
          }
          continue;
        }
        let groupId = 'dry-run-group-id';
        if (!dryRun) {
          const created = await db.group.create({
            data: { realmId, name: group.name, parentId },
          });
          groupId = created.id;
          groupIds?.set(path, groupId);
        }
        report.summary.groups.created++;
        if (group.subGroups?.length) {
          await this.importGroups(
            group.subGroups,
            realmId,
            dryRun ? null : groupId,
            report,
            dryRun,
            tx,
            groupIds,
            path,
          );
        }
      } catch (error: unknown) {
        // A nested group has already recorded the failure at its source.
        if (report.errors.length) throw error;
        report.summary.groups.failed++;
        report.errors.push({
          entity: 'group',
          name: group.name,
          error: (error as Error).message,
        });
        throw error;
      }
    }
  }

  /**
   * Keycloak's client roles (`roles.client`), for each client that was
   * imported or already exists. Roles of Keycloak's own clients are skipped
   * like the clients themselves.
   */
  private async importClientRoles(
    data: KeycloakRealmExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    for (const [clientId, roles] of Object.entries(data.roles?.client ?? {})) {
      if (this.isKeycloakBuiltinClient(clientId) || !roles?.length) continue;
      // A SAML client becomes a SAML service provider (importSamlClient),
      // which has no client roles: said the same way in a dry run.
      if (
        (data.clients ?? []).some(
          (c) => c.clientId === clientId && c.protocol === 'saml',
        )
      ) {
        report.warnings.push({
          entity: 'role',
          message: `Roles of SAML client '${clientId}' were not imported: a SAML application has no client roles`,
        });
        continue;
      }
      const client = dryRun
        ? (data.clients ?? []).some((c) => c.clientId === clientId)
          ? { id: 'dry-run-client-id' }
          : null
        : await db.client.findFirst({
            where: { realmId, clientId },
            select: { id: true },
          });
      if (!client) {
        report.warnings.push({
          entity: 'role',
          message: `Roles of client '${clientId}' were not imported: the client is not in the export`,
        });
        continue;
      }
      for (const role of roles) {
        try {
          if (!dryRun) {
            const existing = await db.role.findFirst({
              where: { realmId, clientId: client.id, name: role.name },
            });
            if (existing) {
              report.summary.roles.skipped++;
              continue;
            }
            await db.role.create({
              data: {
                realmId,
                clientId: client.id,
                name: role.name,
                description: role.description,
              },
            });
          }
          report.summary.roles.created++;
        } catch (error: unknown) {
          report.summary.roles.failed++;
          report.errors.push({
            entity: 'role',
            name: `${clientId}/${role.name}`,
            error: (error as Error).message,
          });
          throw error;
        }
      }
    }
  }

  /** Looks a Keycloak role reference up in the realm being imported. */
  private roleFinder(
    tx: PrismaTx | undefined,
    realmId: string,
  ): (ref: KeycloakRoleRef) => Promise<string | null> {
    const db = tx ?? this.prisma;
    const ids = new Map<string, string | null>();
    return async (ref) => {
      const key = `${ref.clientId ?? ''}\u0000${ref.name}`;
      if (ids.has(key)) return ids.get(key)!;
      let clientDbId: string | null = null;
      if (ref.clientId) {
        const client = await db.client.findFirst({
          where: { realmId, clientId: ref.clientId },
          select: { id: true },
        });
        if (!client) {
          ids.set(key, null);
          return null;
        }
        clientDbId = client.id;
      }
      const role = await db.role.findFirst({
        where: { realmId, clientId: clientDbId, name: ref.name },
        select: { id: true },
      });
      ids.set(key, role?.id ?? null);
      return role?.id ?? null;
    };
  }

  /** Keycloak's own roles, which an import leaves out. */
  private isKeycloakBuiltinRole(
    data: KeycloakRealmExport,
    ref: KeycloakRoleRef,
  ): boolean {
    if (ref.clientId) return this.isKeycloakBuiltinClient(ref.clientId);
    return [
      'offline_access',
      'uma_authorization',
      `default-roles-${this.sourceRealmName(data)}`,
    ].includes(ref.name);
  }

  private sourceRealmName(data: KeycloakRealmExport): string {
    return typeof data.realm === 'string'
      ? data.realm
      : (((data.realm as unknown as Record<string, unknown>)['realm'] as
          string | undefined) ?? String(data.realm));
  }

  /**
   * Keycloak composite roles (`composite: true` with `composites`): each
   * imported role gets the roles it contains. A contained role that was not
   * imported, or a link that would close a cycle, is left out with a
   * warning; Keycloak's own roles are left out silently.
   */
  private async importCompositeRoles(
    data: KeycloakRealmExport,
    findRole: (ref: KeycloakRoleRef) => Promise<string | null>,
    report: MigrationReport,
    tx?: PrismaTx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    const roles: Array<{ ref: KeycloakRoleRef; role: KeycloakRole }> = [
      ...(data.roles?.realm ?? []).map((role) => ({
        ref: { clientId: null, name: role.name },
        role,
      })),
      ...Object.entries(data.roles?.client ?? {}).flatMap(([clientId, list]) =>
        (list ?? []).map((role) => ({
          ref: { clientId, name: role.name },
          role,
        })),
      ),
    ];
    for (const { ref, role } of roles) {
      if (!role.composites) continue;
      if (this.isKeycloakBuiltinRole(data, ref)) continue;
      const parentId = await findRole(ref);
      if (!parentId) continue;
      const children = keycloakRoleRefs(
        role.composites.realm,
        role.composites.client,
      );
      for (const child of children) {
        if (this.isKeycloakBuiltinRole(data, child)) continue;
        const childId = await findRole(child);
        if (!childId) {
          report.warnings.push({
            entity: 'role',
            message: `Composite role '${roleLabel(ref)}': contained role '${roleLabel(child)}' was not imported and is left out`,
          });
          continue;
        }
        if (await wouldCreateCycle(db, parentId, [childId])) {
          report.warnings.push({
            entity: 'role',
            message: `Composite role '${roleLabel(ref)}': '${roleLabel(child)}' is left out, it contains '${roleLabel(ref)}' (a cycle)`,
          });
          continue;
        }
        await db.roleComposite.createMany({
          data: [{ parentRoleId: parentId, childRoleId: childId }],
          skipDuplicates: true,
        });
      }
    }
  }

  /** Keycloak group role mappings: realm roles and client roles. */
  private async importGroupRoles(
    groups: KeycloakGroup[],
    parentPath: string,
    groupIds: Map<string, string>,
    findRole: (ref: KeycloakRoleRef) => Promise<string | null>,
    report: MigrationReport,
    tx?: PrismaTx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    for (const group of groups) {
      const path = `${parentPath}/${group.name}`;
      const groupId = groupIds.get(path);
      const refs = keycloakRoleRefs(group.realmRoles, group.clientRoles);
      if (groupId && refs.length > 0) {
        const roleIds: string[] = [];
        for (const ref of refs) {
          const roleId = await findRole(ref);
          if (roleId) roleIds.push(roleId);
          else {
            report.warnings.push({
              entity: 'group',
              message: `Group '${path}': role '${roleLabel(ref)}' was not imported, mapping left out`,
            });
          }
        }
        if (roleIds.length > 0) {
          await db.groupRole.createMany({
            data: roleIds.map((roleId) => ({ groupId, roleId })),
            skipDuplicates: true,
          });
        }
      }
      if (group.subGroups?.length) {
        await this.importGroupRoles(
          group.subGroups,
          path,
          groupIds,
          findRole,
          report,
          tx,
        );
      }
    }
  }

  private async importClientScopes(
    data: KeycloakRealmExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    for (const [i, scope] of (data.clientScopes ?? []).entries()) {
      // A name the admin API would refuse is skipped, not imported: client
      // scope names are public (discovery). The name is not repeated in
      // the report.
      if (!isValidClientScopeName(scope.name)) {
        report.summary.scopes.skipped++;
        report.warnings.push({
          entity: 'scope',
          message: `clientScopes[${i}]: not imported, its name ${CLIENT_SCOPE_NAME_RULE}`,
        });
        continue;
      }
      try {
        const existing = await db.clientScope.findFirst({
          where: { realmId, name: scope.name },
        });
        if (existing) {
          report.summary.scopes.skipped++;
          continue;
        }
        // Keep Keycloak's target switches. Only import flat realm role
        // lists: a nested path such as realm_access.roles would become
        // a literal key here, and a role prefix would be lost.
        const mappers = (scope.protocolMappers ?? []).filter((m) => {
          if ((m.protocol ?? 'openid-connect') !== 'openid-connect')
            return false;
          if (m.protocolMapper === GROUP_MEMBERSHIP_MAPPER_TYPE) return true;
          const claim = m.config?.['claim.name'];
          return (
            m.protocolMapper === REALM_ROLE_MAPPER_TYPE &&
            typeof claim === 'string' &&
            claim.trim() !== '' &&
            !claim.includes('.') &&
            !m.config?.['usermodel.realmRoleMapping.rolePrefix'] &&
            m.config?.['multivalued'] !== 'false'
          );
        });
        if (!dryRun) {
          await db.clientScope.create({
            data: {
              realmId,
              name: scope.name,
              description: scope.description,
              protocol: scope.protocol ?? 'openid-connect',
              ...(mappers.length > 0
                ? {
                    protocolMappers: {
                      create: mappers.map((m) => ({
                        name: m.name,
                        protocol: 'openid-connect',
                        mapperType: m.protocolMapper,
                        config: { ...(m.config ?? {}) },
                      })),
                    },
                  }
                : {}),
            },
          });
        }
        report.summary.scopes.created++;
      } catch (error: unknown) {
        report.summary.scopes.failed++;
        report.errors.push({
          entity: 'scope',
          name: scope.name,
          error: (error as Error).message,
        });
        throw error;
      }
    }
  }

  private async importClients(
    data: KeycloakRealmExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    // The algorithms the realm has keys of: a client keeps its algorithm
    // only then (a realm that existed before the import may lack one).
    let realmAlgorithms: Set<string> | undefined;
    const signsWith = async (alg: string): Promise<boolean> => {
      if (dryRun) return true;
      realmAlgorithms ??= new Set(
        (
          await db.realmSigningKey.findMany({
            where: { realmId, active: true },
            select: { algorithm: true },
          })
        ).map((k) => k.algorithm),
      );
      return realmAlgorithms.has(alg);
    };
    for (const client of data.clients ?? []) {
      if (this.isKeycloakBuiltinClient(client.clientId)) continue;
      if (client.protocol === 'saml') {
        await this.importSamlClient(client, realmId, report, dryRun, db);
        continue;
      }
      try {
        const existing = await db.client.findFirst({
          where: { realmId, clientId: client.clientId },
        });
        if (existing) {
          report.summary.clients.skipped++;
          continue;
        }
        // Keycloak allows `/*` wildcards; Idenplane matches redirect URIs
        // exactly since 0.11.0. A wildcard client is imported with the
        // insecure opt-in so it keeps working, and the report says so.
        const wildcards = wildcardRedirectUris(client.redirectUris ?? []);
        if (wildcards.length > 0) {
          report.warnings.push({
            entity: 'client',
            message:
              `Client '${client.clientId}' has wildcard redirect URIs (${wildcards.join(', ')}). ` +
              'They keep working through allowInsecureWildcardRedirectUris, which is insecure: ' +
              'register the exact redirect URIs and turn it off.',
          });
        }
        const auth = keycloakClientAuth(client);
        if (auth.warning) {
          report.warnings.push({ entity: 'client', message: auth.warning });
        }
        // Direct Access Grants is Keycloak's password grant, which
        // Idenplane removed in 1.0: nothing is mapped, and the report says so.
        if (client.directAccessGrantsEnabled) {
          report.warnings.push({
            entity: 'client',
            message:
              `Client '${client.clientId}' has Direct Access Grants on: skipped, the password grant was removed in Idenplane 1.0. ` +
              'Sign its users in with the authorization code grant and PKCE instead.',
          });
        }
        const exchange = keycloakTokenExchange(client);
        if (exchange.warning) {
          report.warnings.push({ entity: 'client', message: exchange.warning });
        }
        const signing = keycloakClientSigningAlgorithms(client);
        for (const message of signing.warnings) {
          report.warnings.push({ entity: 'client', message });
        }
        const algorithms: Record<string, string> = {};
        for (const field of [
          'idTokenSignedResponseAlg',
          'accessTokenSignedResponseAlg',
        ] as const) {
          const alg = signing[field];
          if (!alg) continue;
          if (await signsWith(alg)) {
            algorithms[field] = alg;
          } else {
            report.warnings.push({
              entity: 'client',
              message: `Client '${client.clientId}' signs with ${alg}, but the realm has no ${alg} key: the realm's default is used. Add a ${alg} key and set ${field} on the client.`,
            });
          }
        }
        if (!dryRun) {
          const grantTypes = [
            ...this.mapKeycloakGrantTypes(client),
            ...(exchange.grantType ? [exchange.grantType] : []),
          ];
          const secretHash =
            client.secret && auth.keepSecret
              ? await this.crypto.hashSecret(client.secret)
              : null;
          const created = await db.client.create({
            data: {
              realmId,
              clientId: client.clientId,
              name: client.name,
              enabled: client.enabled ?? true,
              clientType: client.publicClient ? 'PUBLIC' : 'CONFIDENTIAL',
              clientSecret: secretHash,
              redirectUris: client.redirectUris ?? [],
              allowInsecureWildcardRedirectUris: wildcards.length > 0,
              webOrigins: (client.webOrigins ?? []).filter((o: string) => {
                if (o === '*') {
                  this.logger.warn(
                    `Keycloak client '${client.clientId}' has a wildcard webOrigin "*" — ` +
                      'it has been stripped during import. ' +
                      'Update the client to use explicit origins.',
                  );
                  return false;
                }
                return true;
              }),
              grantTypes,
              requireConsent: client.consentRequired ?? false,
              // Keycloak's "Pushed authorization request required" switch.
              requirePushedAuthorizationRequests:
                client.attributes?.['require.pushed.authorization.requests'] ===
                'true',
              baseUrl: keycloakHomeUrl(client),
              ...algorithms,
              // Keycloak's "Require DPoP bound tokens" (RFC 9449 §5.2).
              requireDpopBoundTokens:
                client.attributes?.['dpop.bound.access.tokens'] === 'true',
              ...(auth.tokenEndpointAuthMethod
                ? {
                    tokenEndpointAuthMethod: auth.tokenEndpointAuthMethod,
                    jwks: auth.jwks as Prisma.InputJsonValue | undefined,
                    jwksUri: auth.jwksUri,
                  }
                : {}),
            },
          });
          await this.importClientScopeAssignments(client, created, realmId, db);
        }
        report.summary.clients.created++;
      } catch (error: unknown) {
        report.summary.clients.failed++;
        report.errors.push({
          entity: 'client',
          name: client.clientId,
          error: (error as Error).message,
        });
        throw error;
      }
    }
  }

  /**
   * The client scopes a Keycloak client has, as its default and optional
   * client scopes, so the claims of their mappers (the groups claim) follow
   * the client. The built-in scopes (`openid`, `profile`, `email`, `roles`,
   * `offline_access`) need no assignment, and a name the realm has no client
   * scope of (Keycloak's own `web-origins`, `acr` or `basic`) is left out.
   */
  private async importClientScopeAssignments(
    client: KeycloakClient,
    created: { id: string },
    realmId: string,
    db: PrismaService | PrismaTx,
  ): Promise<void> {
    const named = (names?: string[]) => [
      ...new Set((names ?? []).filter((name) => !isBuiltInScope(name))),
    ];
    const defaults = named(client.defaultClientScopes);
    const optional = named(client.optionalClientScopes).filter(
      (name) => !defaults.includes(name),
    );
    if (defaults.length + optional.length === 0) return;
    const scopes = await db.clientScope.findMany({
      where: { realmId, name: { in: [...defaults, ...optional] } },
      select: { id: true, name: true },
    });
    const ids = new Map(scopes.map((scope) => [scope.name, scope.id]));
    const rows = (names: string[]) =>
      names.flatMap((name) => {
        const clientScopeId = ids.get(name);
        return clientScopeId ? [{ clientId: created.id, clientScopeId }] : [];
      });
    const defaultRows = rows(defaults);
    const optionalRows = rows(optional);
    if (defaultRows.length > 0) {
      await db.clientDefaultScope.createMany({
        data: defaultRows,
        skipDuplicates: true,
      });
    }
    if (optionalRows.length > 0) {
      await db.clientOptionalScope.createMany({
        data: optionalRows,
        skipDuplicates: true,
      });
    }
  }

  /** A Keycloak SAML client, as a SAML service provider (see keycloakSamlServiceProvider). */
  private async importSamlClient(
    client: KeycloakClient,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
    db: PrismaService | PrismaTx,
  ): Promise<void> {
    try {
      const existing = await db.samlServiceProvider.findUnique({
        where: { realmId_entityId: { realmId, entityId: client.clientId } },
      });
      if (existing) {
        report.summary.clients.skipped++;
        return;
      }
      const planned = keycloakSamlServiceProvider(client);
      for (const message of planned.warnings) {
        report.warnings.push({ entity: 'client', message });
      }
      if (!planned.data) {
        report.summary.clients.skipped++;
        report.warnings.push({
          entity: 'client',
          message:
            planned.skipReason ??
            `SAML client '${client.clientId}' not imported`,
        });
        return;
      }
      if (!dryRun) {
        await db.samlServiceProvider.create({
          data: { ...planned.data, realmId },
        });
      }
      report.summary.clients.created++;
    } catch (error: unknown) {
      report.summary.clients.failed++;
      report.errors.push({
        entity: 'client',
        name: client.clientId,
        error: (error as Error).message,
      });
      throw error;
    }
  }

  /**
   * Keycloak's LDAP providers and their mappers (see keycloak-ldap.ts).
   * Returns the ids of the providers created by Keycloak component id, so
   * the imported users stay linked to them.
   */
  private async importUserFederations(
    data: KeycloakRealmExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<Map<string, string>> {
    const db = tx ?? this.prisma;
    const ids = new Map<string, string>();
    if (!data.components?.[KEYCLOAK_USER_STORAGE]?.length) return ids;
    const custom = new Set(
      dryRun
        ? []
        : (
            await db.customAttribute.findMany({
              where: { realmId },
              select: { name: true },
            })
          ).map((a) => a.name),
    );
    for (const provider of keycloakLdapProviders(data, custom)) {
      for (const message of provider.warnings) {
        report.warnings.push({ entity: 'userFederation', message });
      }
      const existing = await db.userFederation.findUnique({
        where: { realmId_name: { realmId, name: provider.name } },
      });
      if (existing) {
        report.summary.userFederations.skipped++;
        if (provider.componentId) ids.set(provider.componentId, existing.id);
        continue;
      }
      if (!dryRun) {
        const created = await db.userFederation.create({
          data: {
            realmId,
            name: provider.name,
            providerType: 'ldap',
            ...provider.data,
            bindCredential: provider.bindCredential
              ? federationSecrets.forCreate(
                  this.crypto,
                  provider.bindCredential,
                )
              : '',
            mappers: {
              create: provider.mappers.map((m) => ({
                ...m,
                config: m.config as Prisma.InputJsonValue,
              })),
            },
          },
        });
        if (provider.componentId) ids.set(provider.componentId, created.id);
      } else if (provider.componentId) {
        ids.set(provider.componentId, `dry-run-provider:${provider.name}`);
      }
      report.summary.userFederations.created++;
    }
    return ids;
  }

  private async importUsers(
    data: KeycloakRealmExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
    tx: PrismaTx | undefined,
    mappings: {
      groupIds?: Map<string, string>;
      findRole?: (ref: KeycloakRoleRef) => Promise<string | null>;
      /** Export records accepted for import, with their IDs on a real run. */
      users: Map<KeycloakUser, string | null>;
      /** Keycloak LDAP component id → id of the provider imported. */
      federations?: Map<string, string>;
    },
  ): Promise<void> {
    const db = tx ?? this.prisma;
    // The realm's languages, as imported: a user's saved language outside
    // them is left out (Keycloak would not use it either).
    const { settings: realmLocales } = keycloakLocales(data);
    const localeRealm = {
      defaultLocale: realmLocales.defaultLocale ?? 'en',
      supportedLocales: realmLocales.supportedLocales ?? [],
    };
    const userLocale = (raw: string | undefined): string | null => {
      const locale = normalizeLocaleTag(raw ?? '');
      return locale && userLocaleProblem(locale, localeRealm) === null
        ? locale
        : null;
    };
    const collisions = new ImportUserCollisions(db, realmId, report);
    const ldapAccounts = new Set<string>();
    for (const user of data.users ?? []) {
      try {
        const conflict = await collisions.check(user.username, user.email);
        if (conflict) {
          collisions.skip(
            user.username,
            conflict.reason,
            conflict.kind === 'existingUsername',
          );
          continue;
        }
        const federationLink = user.federationLink
          ? mappings.federations?.get(user.federationLink)
          : undefined;
        const federationExternalId = user.attributes?.['LDAP_ID']?.[0] || null;
        const ldapAccount =
          federationLink && federationExternalId
            ? JSON.stringify([federationLink, federationExternalId])
            : null;
        if (
          ldapAccount &&
          (ldapAccounts.has(ldapAccount) ||
            (await db.user.findFirst({
              where: { federationLink, federationExternalId },
              select: { id: true },
            })))
        ) {
          collisions.skip(
            user.username,
            'LDAP account is already linked to another user',
          );
          continue;
        }

        const imported = keycloakPassword(user.credentials);
        if (imported.warning) {
          report.warnings.push({
            entity: 'user',
            message: `User '${user.username}': ${imported.warning}`,
          });
        }
        const hash =
          imported.plaintext !== undefined
            ? await this.crypto.hashPassword(imported.plaintext)
            : imported.hash;
        const algorithm = imported.algorithm;
        const otp = keycloakOtp(user.credentials);
        for (const warning of otp.warnings) {
          report.warnings.push({
            entity: 'user',
            message: `User '${user.username}': ${warning}`,
          });
        }
        let createdId: string | null = null;

        if (!dryRun) {
          const [created] = await db.user.createManyAndReturn({
            skipDuplicates: true,
            select: { id: true },
            data: {
              realmId,
              username: user.username,
              email: user.email,
              firstName: user.firstName,
              lastName: user.lastName,
              enabled: user.enabled ?? true,
              emailVerified: user.emailVerified ?? false,
              passwordHash: hash,
              passwordAlgorithm: algorithm,
              // A user from an LDAP provider stays linked to it, by the
              // entry's UUID (Keycloak's LDAP_ID attribute).
              ...(federationLink
                ? { federationLink, federationExternalId }
                : {}),
              // Keycloak keeps the user's language in the `locale` attribute.
              locale: userLocale(user.attributes?.['locale']?.[0]),
            },
          });

          if (!created) {
            collisions.skip(
              user.username,
              'username, email, or LDAP account was taken during import',
            );
            continue;
          }
          createdId = created.id;

          // The authenticator app the user had in Keycloak keeps working.
          if (otp.totp) {
            await db.userCredential.create({
              data: {
                userId: created.id,
                type: 'totp',
                secretKey: totpSecret.forCreate(this.crypto, otp.totp.base32),
                algorithm: otp.totp.algorithm,
                digits: otp.totp.digits,
                period: otp.totp.period,
                verified: true,
              },
            });
          }

          const roleIds = new Set<string>();
          for (const ref of keycloakRoleRefs(
            user.realmRoles,
            user.clientRoles,
          )) {
            const roleId = await mappings.findRole?.(ref);
            if (roleId) roleIds.add(roleId);
          }
          if (roleIds.size) {
            await db.userRole.createMany({
              data: [...roleIds].map((roleId) => ({
                userId: created.id,
                roleId,
              })),
              skipDuplicates: true,
            });
          }
        }
        const groupIds = new Set<string>();
        for (const path of user.groups ?? []) {
          const groupId = mappings.groupIds?.get(
            path.startsWith('/') ? path : `/${path}`,
          );
          if (groupId) groupIds.add(groupId);
          else if (mappings.groupIds)
            report.warnings.push({
              entity: 'user',
              message: `User '${user.username}': group '${path}' was not imported, membership left out`,
            });
        }
        if (createdId && groupIds.size) {
          await db.userGroup.createMany({
            data: [...groupIds].map((groupId) => ({
              userId: createdId,
              groupId,
            })),
            skipDuplicates: true,
          });
        }
        collisions.accept(user.username, user.email);
        if (ldapAccount) ldapAccounts.add(ldapAccount);
        report.summary.users.created++;
        if (otp.totp) report.summary.otpCredentials.created++;
        mappings.users.set(user, createdId);
      } catch (error: unknown) {
        report.summary.users.failed++;
        const errRecord = error as { message?: string };
        report.errors.push({
          entity: 'user',
          name: user.username,
          error: errRecord.message ?? String(error),
        });
        throw error;
      }
    }
  }

  private async importIdentityProviders(
    data: KeycloakRealmExport,
    realm: { id: string; name: string },
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<Map<string, string | null>> {
    const db = tx ?? this.prisma;
    const realmId = realm.id;
    // alias → id of each provider users can be linked to (null: dry run).
    const aliases = new Map<string, string | null>();
    const clientIds = new Set((data.clients ?? []).map((c) => c.clientId));
    for (const idp of data.identityProviders ?? []) {
      const config = idp.config ?? {};
      const mapped = this.mapKeycloakProviderType(idp.providerId);
      const idpMappers = (data.identityProviderMappers ?? []).filter(
        (m) => m.identityProviderAlias === idp.alias,
      );
      const kcSaml =
        mapped?.providerType === 'saml'
          ? keycloakSamlConfig(config, idpMappers)
          : undefined;
      const plan: IdpImportPlan = kcSaml?.unsupported
        ? { skip: true, reason: kcSaml.unsupported }
        : planIdpImport({
            alias: idp.alias,
            providerType: mapped?.providerType ?? idp.providerId,
            wellKnown: mapped?.wellKnown,
            enabled: idp.enabled ?? true,
            saml: kcSaml?.saml,
            fields: {
              clientId: config['clientId'],
              clientSecret: config['clientSecret'],
              authorizationUrl: config['authorizationUrl'],
              tokenUrl: config['tokenUrl'],
              userinfoUrl: config['userInfoUrl'],
              jwksUrl: config['jwksUrl'],
              issuer: config['issuer'],
              defaultScopes: config['defaultScope'],
            },
          });
      if (!reportIdpPlan(report, idp.alias, plan)) continue;
      for (const note of kcSaml?.notes ?? []) {
        report.warnings.push({
          entity: 'identity_provider',
          message: `Identity provider '${idp.alias}': ${note}`,
        });
      }
      try {
        const existing = await db.identityProvider.findFirst({
          where: { realmId, alias: idp.alias },
        });
        if (existing) {
          report.summary.identityProviders.skipped++;
          aliases.set(idp.alias, existing.id);
          continue;
        }
        const converted = keycloakIdpMappers(idpMappers, {
          providerSyncMode: config['syncMode'],
          saml: plan.providerType === 'saml',
          clientIds,
        });
        let created: { id: string } | null = null;
        if (!dryRun) {
          created = await db.identityProvider.create({
            data: {
              realmId,
              alias: idp.alias,
              displayName: idp.displayName ?? idp.alias,
              trustEmail: idp.trustEmail ?? false,
              ...idpCreateData(plan, (secret) =>
                idpSecrets.forCreate(this.crypto, secret),
              ),
            },
            select: { id: true },
          });
        }
        report.summary.identityProviders.created++;
        aliases.set(idp.alias, created?.id ?? null);
        const notes = [...converted.notes];
        const names = new Set<string>();
        for (const fields of converted.mappers) {
          const checked = checkIdpMapper({ ...fields });
          if (!checked.ok) {
            notes.push(
              `its mapper '${fields.name}' was not imported: ${checked.errors.join('; ')}`,
            );
            continue;
          }
          // Mapper names are unique per provider: a second one would fail
          // the whole import's transaction.
          if (names.has(checked.mapper.name)) {
            notes.push(
              `its mapper '${fields.name}' was not imported: another mapper has that name`,
            );
            continue;
          }
          names.add(checked.mapper.name);
          // A dry run has written no roles or groups to look the target up in.
          if (!created) continue;
          const target = await resolveMapperTarget(db, realm, checked.mapper);
          if (!target.ok) {
            notes.push(
              `its mapper '${fields.name}' was not imported: ${target.error}`,
            );
            continue;
          }
          await db.identityProviderMapper.create({
            data: { ...checked.mapper, identityProviderId: created.id },
          });
        }
        for (const note of notes) {
          report.warnings.push({
            entity: 'identity_provider',
            message: `Identity provider '${idp.alias}': ${note}`,
          });
        }
      } catch (error: unknown) {
        report.summary.identityProviders.failed++;
        report.errors.push({
          entity: 'identity_provider',
          name: idp.alias,
          error: (error as Error).message,
        });
        throw error;
      }
    }
    return aliases;
  }

  /**
   * The links of the imported users to identity provider accounts
   * (`federatedIdentities`), so a user who signed in to Keycloak through
   * Google or a company IdP lands on the same account here. A link to a
   * provider that was not imported, or to an external account another user
   * is already linked to, is left out with a warning. Users that already
   * existed are left as they are, like their roles.
   */
  private async importFederatedIdentities(
    data: KeycloakRealmExport,
    realmId: string,
    imported: {
      users: Map<KeycloakUser, string | null>;
      aliases: Map<string, string | null>;
    },
    report: MigrationReport,
    dryRun: boolean,
    tx?: PrismaTx,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    // alias + external id, so no two users take the same external account.
    const taken = new Set<string>();
    for (const user of data.users ?? []) {
      if (!imported.users.has(user)) continue;
      const userId = imported.users.get(user) ?? null;
      const linked = new Set<string>();
      for (const link of user.federatedIdentities ?? []) {
        const alias = link?.identityProvider;
        const externalId = link?.userId;
        const skip = (reason: string) => {
          report.summary.federatedIdentities.skipped++;
          report.warnings.push({
            entity: 'user',
            message: `User '${user.username}': link to identity provider '${String(alias)}' not imported: ${reason}`,
          });
        };
        if (typeof alias !== 'string' || typeof externalId !== 'string') {
          skip('the export names no provider or external user id');
          continue;
        }
        if (!externalId || externalId.length > 255) {
          skip('the external user id is empty or too long');
          continue;
        }
        if (!imported.aliases.has(alias)) {
          skip('that identity provider was not imported');
          continue;
        }
        if (linked.has(alias)) {
          skip('the user has another link to that provider');
          continue;
        }
        const key = `${alias}\u0000${externalId}`;
        const idpId = imported.aliases.get(alias) ?? null;
        try {
          const other =
            taken.has(key) ||
            (idpId !== null &&
              (await db.federatedIdentity.findFirst({
                where: {
                  identityProviderId: idpId,
                  externalUserId: externalId,
                },
                select: { id: true },
              })) !== null);
          if (other) {
            skip('another user is already linked to that external account');
            continue;
          }
          if (!dryRun && userId && idpId) {
            const { count } = await db.federatedIdentity.createMany({
              skipDuplicates: true,
              data: {
                userId,
                identityProviderId: idpId,
                externalUserId: externalId,
                externalUsername:
                  typeof link.userName === 'string' && link.userName
                    ? link.userName.slice(0, 255)
                    : null,
              },
            });
            if (!count) {
              skip('that external account was linked during import');
              continue;
            }
          }
          taken.add(key);
          linked.add(alias);
          report.summary.federatedIdentities.created++;
        } catch (error: unknown) {
          report.summary.federatedIdentities.failed++;
          report.errors.push({
            entity: 'federated_identity',
            name: `${user.username}/${alias}`,
            error: (error as Error).message,
          });
          throw error;
        }
      }
    }
  }

  private mapKeycloakGrantTypes(client: KeycloakClient): string[] {
    const grants: string[] = [];
    if (client.standardFlowEnabled !== false) grants.push('authorization_code');
    // directAccessGrantsEnabled (the password grant) maps to nothing: see the
    // warning in the client import.
    if (client.serviceAccountsEnabled) grants.push('client_credentials');
    grants.push('refresh_token');
    return grants;
  }

  /**
   * The Idenplane provider type of a Keycloak identity provider, with the
   * well-known endpoints of the social providers whose export carries no
   * URLs. Null for a type Idenplane cannot broker (social providers whose
   * endpoints it does not know).
   */
  private mapKeycloakProviderType(providerId: string): {
    providerType: string;
    wellKnown?: 'google' | 'github' | 'microsoft';
  } | null {
    switch (providerId) {
      case 'oidc':
      case 'keycloak-oidc':
        return { providerType: 'oidc' };
      case 'google':
        return { providerType: 'oidc', wellKnown: 'google' };
      case 'microsoft':
        return { providerType: 'oidc', wellKnown: 'microsoft' };
      case 'github':
        return { providerType: 'oauth2', wellKnown: 'github' };
      case 'saml':
        return { providerType: 'saml' };
      default:
        return null;
    }
  }

  private isKeycloakBuiltinClient(clientId: string): boolean {
    return [
      'account',
      'account-console',
      'admin-cli',
      'broker',
      'realm-management',
      'security-admin-console',
    ].includes(clientId);
  }
}

/**
 * The user attributes a Keycloak `saml-user-attribute-idp-mapper` fills that
 * the broker maps (Keycloak treats only these three specially; any other
 * `user.attribute` is a custom attribute, which the broker does not import).
 */
const KEYCLOAK_ATTRIBUTE_TARGETS: Record<
  string,
  'email' | 'firstName' | 'lastName'
> = {
  email: 'email',
  firstName: 'firstName',
  lastName: 'lastName',
};

/** A Keycloak SAML provider in samlConfig terms, see keycloakSamlConfig. */
export interface KeycloakSamlImport {
  /** Raw samlConfig, for validateSamlConfig. */
  saml: Record<string, unknown>;
  /** Set when the provider cannot be imported faithfully: skip it. */
  unsupported?: string;
  /** Mappers not carried over, for the report. */
  notes: string[];
}

/**
 * A Keycloak SAML identity provider's config as a raw samlConfig, from the
 * keys of Keycloak's SAMLIdentityProviderConfig (and IdentityProviderModel's
 * `allowedClockSkew`, in seconds) and its `saml-user-attribute-idp-mapper`
 * mappers. Keycloak stores everything as strings; what is missing or
 * unusable is left for validateSamlConfig to name. `entityId` in Keycloak is
 * its own (SP) entity ID, not the IdP's: the IdP's is `idpEntityId`.
 *
 * The broker matches attributes by `Name` only. A provider that identifies
 * users by an attribute's FriendlyName (`principalType:
 * FRIENDLY_ATTRIBUTE`), or by an attribute it does not name, is not
 * imported: falling back to the NameID would link every user to a
 * different identity than Keycloak did.
 */
export function keycloakSamlConfig(
  config: Record<string, string>,
  mappers: KeycloakIdentityProviderMapper[],
): KeycloakSamlImport {
  const str = (key: string) => {
    const v = config[key];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const flag = (key: string) =>
    config[key] === undefined ? undefined : config[key] === 'true';
  const certificates = (str('signingCertificate') ?? '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const skew = Number(str('allowedClockSkew'));
  const notes: string[] = [];
  const attributes: Record<string, string> = {};
  for (const mapper of mappers) {
    if (mapper.identityProviderMapper !== 'saml-user-attribute-idp-mapper') {
      continue;
    }
    const userAttribute = mapper.config?.['user.attribute'] ?? '';
    const target = KEYCLOAK_ATTRIBUTE_TARGETS[userAttribute];
    if (!target) continue;
    const name = mapper.config?.['attribute.name'];
    const friendly = mapper.config?.['attribute.friendly.name'];
    if (name) {
      attributes[target] = name;
    } else if (friendly) {
      notes.push(
        `its mapper '${mapper.name ?? userAttribute}' reads the attribute by FriendlyName ('${friendly}'), which Idenplane does not match; ${target} uses the usual attribute names until you set the attribute's Name in the admin console.`,
      );
    }
  }
  const principalType = str('principalType') ?? 'SUBJECT';
  const principalAttribute = str('principalAttribute');
  let unsupported: string | undefined;
  if (principalType === 'FRIENDLY_ATTRIBUTE') {
    unsupported =
      `Keycloak identifies its users by the FriendlyName of an attribute ('${principalAttribute ?? ''}'), and Idenplane matches attributes by Name. ` +
      `Importing it with the NameID would link every user to a different identity. Add it in the admin console with that attribute's Name as the subject attribute.`;
  } else if (principalType === 'ATTRIBUTE' && !principalAttribute) {
    unsupported =
      'Keycloak identifies its users by an attribute (principalType ATTRIBUTE) but the export names none; add it in the admin console with the subject attribute set.';
  } else if (principalType !== 'SUBJECT' && principalType !== 'ATTRIBUTE') {
    unsupported = `Keycloak principalType '${principalType}' is not supported.`;
  }
  // Logout: Keycloak sends LogoutRequests over HTTP-POST when
  // postBindingLogout is on; back-channel (SOAP) logout has no equivalent.
  if (config['backchannelSupported'] === 'true') {
    notes.push(
      'Keycloak supported back-channel (SOAP) logout with it; Idenplane does Single Logout through the browser (HTTP-Redirect and HTTP-POST) only.',
    );
  }
  if (
    config['wantAssertionsEncrypted'] === 'true' ||
    config['encryptionAlgorithm']
  ) {
    notes.push(
      'It encrypts assertions: register Idenplane’s SP metadata (with its encryption certificate) at the identity provider, since Keycloak’s encryption key is not carried over.',
    );
  }
  const saml: Record<string, unknown> = {
    entityId: str('idpEntityId'),
    ssoUrl: str('singleSignOnServiceUrl'),
    ssoBinding:
      config['postBindingAuthnRequest'] === 'true' ? 'post' : 'redirect',
    signingCertificates: certificates,
    nameIdFormat: str('nameIDPolicyFormat'),
    signAuthnRequests: flag('wantAuthnRequestsSigned'),
    wantAssertionsSigned: flag('wantAssertionsSigned'),
    wantAssertionsEncrypted: flag('wantAssertionsEncrypted'),
    // Keycloak's SP key transport choice: RSA1_5 needs the opt-in.
    allowRsa15KeyTransport:
      str('encryptionAlgorithm') === 'RSA1_5' ? true : undefined,
    sloUrl: str('singleLogoutServiceUrl'),
    sloBinding: str('singleLogoutServiceUrl')
      ? config['postBindingLogout'] === 'true'
        ? 'post'
        : 'redirect'
      : undefined,
    clockSkewSeconds:
      Number.isInteger(skew) && skew >= 0 ? Math.min(skew, 600) : undefined,
    subjectAttribute:
      principalType === 'ATTRIBUTE' ? principalAttribute : undefined,
    attributes,
  };
  for (const key of Object.keys(saml)) {
    if (saml[key] === undefined) delete saml[key];
  }
  return { saml, unsupported, notes };
}
