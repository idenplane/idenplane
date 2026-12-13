import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import type { Auth0Export } from './auth0-types.js';
import { ImportUserCollisions } from './import-user-collisions.js';
import { createEmptyReport, type MigrationReport } from './migration-report.js';
import { auth0Password } from './password-import.js';
import { partitionClientGrantTypes } from '../clients/grant-types.js';
import { idpSecrets } from '../identity-providers/idp-secrets.js';
import {
  idpCreateData,
  planIdpImport,
  reportIdpPlan,
  samlFromMetadata,
} from './idp-import.js';
import { planAuth0Organization } from './auth0-organizations.js';

export interface Auth0ImportOptions {
  dryRun: boolean;
  targetRealm: string;
}

@Injectable()
export class Auth0ImporterService {
  private readonly logger = new Logger(Auth0ImporterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async importData(
    data: Auth0Export,
    options: Auth0ImportOptions,
  ): Promise<MigrationReport> {
    const report = createEmptyReport('auth0', options.dryRun);

    // Verify realm exists
    const realm = await this.prisma.realm.findUnique({
      where: { name: options.targetRealm },
    });
    if (!realm) {
      report.errors.push({
        entity: 'realm',
        name: options.targetRealm,
        error: `Realm '${options.targetRealm}' does not exist. Create it first.`,
      });
      report.completedAt = new Date();
      return report;
    }

    // 1. Import roles
    await this.importRoles(data, realm.id, report, options.dryRun);

    // 2. Import clients
    await this.importClients(data, realm.id, report, options.dryRun);

    // 3. Import users
    const users = await this.importUsers(
      data,
      realm.id,
      report,
      options.dryRun,
    );

    // 4. Import connections as identity providers
    const aliases = await this.importConnections(
      data,
      realm.id,
      report,
      options.dryRun,
    );

    // 5. Organizations, their members and SSO connections
    await this.importOrganizations(
      data,
      realm.id,
      { users, aliases },
      report,
      options.dryRun,
    );

    report.completedAt = new Date();
    return report;
  }

  private async importRoles(
    data: Auth0Export,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<void> {
    for (const role of data.roles ?? []) {
      try {
        const existing = await this.prisma.role.findFirst({
          where: { realmId, name: role.name, clientId: null },
        });
        if (existing) {
          report.summary.roles.skipped++;
          continue;
        }
        if (!dryRun) {
          await this.prisma.role.create({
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
      }
    }
  }

  private async importClients(
    data: Auth0Export,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<void> {
    for (const client of data.clients ?? []) {
      try {
        const existing = await this.prisma.client.findFirst({
          where: { realmId, clientId: client.client_id },
        });
        if (existing) {
          report.summary.clients.skipped++;
          continue;
        }
        // Only grant types Idenplane serves are stored: anything else (e.g.
        // implicit) would leave a client the admin API refuses to save.
        const { supported: grantTypes, unsupported } =
          partitionClientGrantTypes(
            this.mapAuth0GrantTypes(client.grant_types ?? []),
          );
        if (unsupported.length) {
          report.warnings.push({
            entity: 'client',
            message: `Client '${client.client_id}': grant types Idenplane does not support were not imported: ${unsupported.join(', ')}.`,
          });
        }
        if (!dryRun) {
          const isPublic = client.token_endpoint_auth_method === 'none';
          const secretHash = client.client_secret
            ? await this.crypto.hashSecret(client.client_secret)
            : null;

          await this.prisma.client.create({
            data: {
              realmId,
              clientId: client.client_id,
              name: client.name,
              enabled: true,
              clientType: isPublic ? 'PUBLIC' : 'CONFIDENTIAL',
              clientSecret: secretHash,
              redirectUris: client.callbacks ?? [],
              webOrigins: (client.allowed_origins ?? []).filter((o: string) => {
                if (o === '*') {
                  this.logger.warn(
                    `Auth0 client '${client.client_id}' has a wildcard webOrigin "*" — ` +
                      'it has been stripped during import. ' +
                      'Update the client to use explicit origins.',
                  );
                  return false;
                }
                return true;
              }),
              grantTypes,
            },
          });
        }
        report.summary.clients.created++;
      } catch (error: unknown) {
        report.summary.clients.failed++;
        report.errors.push({
          entity: 'client',
          name: client.client_id,
          error: (error as Error).message,
        });
      }
    }
  }

  private async importUsers(
    data: Auth0Export,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<Map<string, string>> {
    // Auth0 user_id → the Idenplane user's id (its username in a dry run),
    // for organization members. A user that already exists (an earlier
    // batch of the same export) counts, so members are added on every run.
    const ids = new Map<string, string>();
    const collisions = new ImportUserCollisions(
      this.prisma,
      realmId,
      report,
      'exact',
    );
    for (const user of data.users ?? []) {
      const username = user.username ?? user.email ?? user.user_id;
      if (!username) {
        report.summary.users.failed++;
        report.errors.push({
          entity: 'user',
          name: 'unknown',
          error: 'No username, email, or user_id',
        });
        continue;
      }
      try {
        const conflict = await collisions.check(username, user.email);
        if (conflict) {
          collisions.skip(
            username,
            conflict.reason,
            conflict.kind === 'existingUsername',
          );
          if (user.user_id && conflict.existingId)
            ids.set(user.user_id, conflict.existingId);
          continue;
        }
        const { hash, algorithm, warning } = auth0Password(user);
        if (warning) {
          report.warnings.push({
            entity: 'user',
            message: `User '${username}': ${warning}`,
          });
        }
        let id = username;
        if (!dryRun) {
          const created = await this.prisma.user.create({
            data: {
              realmId,
              username,
              email: user.email,
              firstName: user.given_name,
              lastName: user.family_name,
              enabled: !(user.blocked ?? false),
              emailVerified: user.email_verified ?? false,
              passwordHash: hash,
              passwordAlgorithm: algorithm,
            },
          });
          id = created.id;
        }
        if (user.user_id) ids.set(user.user_id, id);
        collisions.accept(username, user.email, id);
        report.summary.users.created++;
      } catch (error: unknown) {
        report.summary.users.failed++;
        report.errors.push({
          entity: 'user',
          name: username,
          error: (error as Error).message,
        });
      }
    }
    return ids;
  }

  private async importConnections(
    data: Auth0Export,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<Set<string>> {
    // The aliases of the connections that are (or, in a dry run, would be)
    // identity providers of the realm.
    const aliases = new Set<string>();
    for (const conn of data.connections ?? []) {
      // Only import social/enterprise connections as IdPs
      if (conn.strategy === 'auth0') {
        report.warnings.push({
          entity: 'connection',
          message: `Database connection '${conn.name}' skipped — Auth0 DB connections don't map to identity providers`,
        });
        continue;
      }
      const opts: Record<string, unknown> = conn.options ?? {};
      const str = (key: string) =>
        typeof opts[key] === 'string' ? opts[key] : undefined;
      const mapped = this.mapAuth0Strategy(conn.strategy);
      const plan = planIdpImport({
        alias: conn.name,
        providerType: mapped?.providerType ?? conn.strategy,
        wellKnown: mapped?.wellKnown,
        saml:
          mapped?.providerType === 'saml' ? auth0SamlConfig(opts) : undefined,
        fields: {
          clientId: str('client_id'),
          clientSecret: str('client_secret'),
          // OIDC connections name them like OIDC discovery; custom OAuth2
          // connections use authorizationURL / tokenURL.
          authorizationUrl:
            str('authorization_endpoint') ?? str('authorizationURL'),
          tokenUrl: str('token_endpoint') ?? str('tokenURL'),
          userinfoUrl: str('userinfo_endpoint'),
          jwksUrl: str('jwks_uri'),
          issuer: str('issuer'),
          defaultScopes: str('scope'),
        },
      });
      if (!reportIdpPlan(report, conn.name, plan)) continue;
      try {
        const existing = await this.prisma.identityProvider.findFirst({
          where: { realmId, alias: conn.name },
        });
        if (existing) {
          report.summary.identityProviders.skipped++;
          aliases.add(conn.name);
          continue;
        }
        if (!dryRun) {
          await this.prisma.identityProvider.create({
            data: {
              realmId,
              alias: conn.name,
              displayName: conn.name,
              trustEmail: false,
              ...idpCreateData(plan, (secret) =>
                idpSecrets.forCreate(this.crypto, secret),
              ),
            },
          });
        }
        report.summary.identityProviders.created++;
        aliases.add(conn.name);
      } catch (error: unknown) {
        report.summary.identityProviders.failed++;
        report.errors.push({
          entity: 'identity_provider',
          name: conn.name,
          error: (error as Error).message,
        });
      }
    }
    return aliases;
  }

  /**
   * Auth0 organizations as organizations of the realm (see
   * planAuth0Organization for the mapping). An organization that already
   * exists (same slug, e.g. from an earlier batch of the same export) is
   * left as it is, but this export's members are added to it.
   */
  private async importOrganizations(
    data: Auth0Export,
    realmId: string,
    imported: { users: Map<string, string>; aliases: Set<string> },
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<void> {
    if (!data.organizations?.length) return;
    // Identity providers an admin created before the import count too.
    const existingIdps = await this.prisma.identityProvider.findMany({
      where: { realmId },
      select: { alias: true },
    });
    const identityProviders = new Set([
      ...imported.aliases,
      ...existingIdps.map((i) => i.alias),
    ]);
    for (const org of data.organizations) {
      const label = String(org?.name ?? org?.id ?? 'unknown');
      const plan = planAuth0Organization(org, {
        connections: data.connections ?? [],
        identityProviders,
        users: imported.users,
      });
      if ('skip' in plan) {
        report.summary.organizations.failed++;
        report.errors.push({
          entity: 'organization',
          name: label,
          error: `Not imported: ${plan.skip}`,
        });
        continue;
      }
      for (const note of plan.notes) {
        report.warnings.push({
          entity: 'organization',
          message: `Organization '${plan.slug}': ${note}`,
        });
      }
      try {
        const existing = await this.prisma.organization.findUnique({
          where: { realmId_slug: { realmId, slug: plan.slug } },
          select: { id: true },
        });
        const count = () => {
          if (existing) report.summary.organizations.skipped++;
          else report.summary.organizations.created++;
        };
        if (dryRun) {
          count();
          continue;
        }
        const organizationId =
          existing?.id ??
          (
            await this.prisma.organization.create({
              data: {
                realmId,
                slug: plan.slug,
                name: plan.name,
                displayName: plan.displayName,
                logoUrl: plan.logoUrl,
                primaryColor: plan.primaryColor,
                autoAssignMembers: plan.autoAssignMembers,
                verifiedDomains: [],
                ssoConnections: {
                  create: plan.ssoConnections.map((c) => ({
                    type: c.type,
                    name: c.alias,
                    enabled: true,
                    identityProviderAlias: c.alias,
                    config: {},
                  })),
                },
              },
              select: { id: true },
            })
          ).id;
        if (plan.members.length) {
          await this.prisma.organizationMember.createMany({
            data: plan.members.map((m) => ({
              organizationId,
              userId: m.userId,
              role: m.role,
            })),
            skipDuplicates: true,
          });
        }
        count();
      } catch (error: unknown) {
        report.summary.organizations.failed++;
        report.errors.push({
          entity: 'organization',
          name: plan.slug,
          error: (error as Error).message,
        });
      }
    }
  }

  private mapAuth0GrantTypes(grantTypes: string[]): string[] {
    const map: Record<string, string> = {
      authorization_code: 'authorization_code',
      client_credentials: 'client_credentials',
      refresh_token: 'refresh_token',
      'urn:ietf:params:oauth:grant-type:device_code':
        'urn:ietf:params:oauth:grant-type:device_code',
    };
    return grantTypes.map((g) => map[g] ?? g).filter(Boolean);
  }

  /**
   * The Idenplane provider type of an Auth0 connection strategy, with the
   * well-known endpoints of social connections whose options carry no URLs.
   * Null for a strategy Idenplane cannot broker: WS-Federation and
   * Auth0-specific enterprise connections (`adfs`, `waad`, ...),
   * passwordless and directory connections, and social connections whose
   * endpoints it does not know. `samlp` is a SAML identity provider.
   */
  private mapAuth0Strategy(strategy: string): {
    providerType: string;
    wellKnown?: 'google' | 'github' | 'microsoft';
  } | null {
    switch (strategy) {
      case 'oidc':
        return { providerType: 'oidc' };
      case 'oauth2':
        return { providerType: 'oauth2' };
      case 'google-oauth2':
        return { providerType: 'oidc', wellKnown: 'google' };
      case 'windowslive':
        return { providerType: 'oidc', wellKnown: 'microsoft' };
      case 'github':
        return { providerType: 'oauth2', wellKnown: 'github' };
      case 'samlp':
        return { providerType: 'saml' };
      default:
        return null;
    }
  }
}

/**
 * An Auth0 `samlp` connection's options as a raw samlConfig: the IdP
 * metadata it carries (`metadataXml`) when there is one, else the sign-in
 * URL, the signing certificate (Auth0 keeps it as base64 of the PEM) and
 * the request binding. Auth0 does not keep the IdP's entity ID outside the
 * metadata, so without metadata the provider is incomplete and skipped.
 */
export function auth0SamlConfig(
  opts: Record<string, unknown>,
): Record<string, unknown> {
  const str = (key: string) =>
    typeof opts[key] === 'string' && opts[key].trim()
      ? opts[key].trim()
      : undefined;
  const fromMetadata = samlFromMetadata(opts['metadataXml']);
  const saml: Record<string, unknown> =
    'saml' in fromMetadata ? { ...fromMetadata.saml } : {};
  saml['ssoUrl'] ??= str('signInEndpoint');
  const certs = saml['signingCertificates'];
  if (!Array.isArray(certs) || certs.length === 0) {
    const raw = str('signingCert');
    if (raw) {
      const decoded = Buffer.from(raw, 'base64').toString('utf-8');
      saml['signingCertificates'] = [
        decoded.includes('-----BEGIN CERTIFICATE-----') ? decoded : raw,
      ];
    }
  }
  const binding = str('protocolBinding');
  if (binding?.endsWith(':HTTP-POST')) saml['ssoBinding'] = 'post';
  if (opts['signSAMLRequest'] === true) saml['signAuthnRequests'] = true;
  for (const key of Object.keys(saml)) {
    if (saml[key] === undefined) delete saml[key];
  }
  return saml;
}
