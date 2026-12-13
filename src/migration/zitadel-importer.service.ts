import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import type { ZitadelExport, ZitadelUser } from './zitadel-types.js';
import { ImportUserCollisions } from './import-user-collisions.js';
import { createEmptyReport, type MigrationReport } from './migration-report.js';
import { partitionClientGrantTypes } from '../clients/grant-types.js';
import { idpSecrets } from '../identity-providers/idp-secrets.js';
import {
  idpCreateData,
  planIdpImport,
  reportIdpPlan,
  samlFromMetadata,
  type IdpImportPlan,
} from './idp-import.js';

export interface ZitadelImportOptions {
  dryRun: boolean;
  targetRealm: string;
}

const INACTIVE_STATES = ['USER_STATE_INACTIVE', 'USER_STATE_LOCKED'];

@Injectable()
export class ZitadelImporterService {
  private readonly logger = new Logger(ZitadelImporterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async importData(
    data: ZitadelExport,
    options: ZitadelImportOptions,
  ): Promise<MigrationReport> {
    const report = createEmptyReport('zitadel', options.dryRun);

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

    await this.importRoles(data, realm.id, report, options.dryRun);
    await this.importClients(data, realm.id, report, options.dryRun);
    await this.importUsers(data, realm.id, report, options.dryRun);
    await this.importIdps(data, realm.id, report, options.dryRun);

    report.completedAt = new Date();
    return report;
  }

  private async importRoles(
    data: ZitadelExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<void> {
    for (const project of data.projects ?? []) {
      for (const role of project.roles ?? []) {
        try {
          const existing = await this.prisma.role.findFirst({
            where: { realmId, name: role.key, clientId: null },
          });
          if (existing) {
            report.summary.roles.skipped++;
            continue;
          }
          if (!dryRun) {
            await this.prisma.role.create({
              data: {
                realmId,
                name: role.key,
                description: role.displayName,
              },
            });
          }
          report.summary.roles.created++;
        } catch (error: unknown) {
          report.summary.roles.failed++;
          report.errors.push({
            entity: 'role',
            name: role.key,
            error: (error as Error).message,
          });
        }
      }
    }
  }

  private async importClients(
    data: ZitadelExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<void> {
    for (const project of data.projects ?? []) {
      for (const app of project.apps ?? []) {
        if (!app.oidcConfig) {
          report.warnings.push({
            entity: 'client',
            message: `App '${app.name ?? app.appId}' has no oidcConfig (likely SAML) — SAML app import isn't supported yet, recreate it manually.`,
          });
          continue;
        }
        try {
          const existing = await this.prisma.client.findFirst({
            where: { realmId, clientId: app.oidcConfig.clientId ?? app.appId },
          });
          if (existing) {
            report.summary.clients.skipped++;
            continue;
          }
          // Only grant types Idenplane serves are stored: anything else
          // (e.g. implicit) would leave a client the admin API refuses to
          // save.
          const { supported: grantTypes, unsupported } =
            partitionClientGrantTypes(
              this.mapZitadelGrantTypes(app.oidcConfig.grantTypes ?? []),
            );
          if (unsupported.length) {
            report.warnings.push({
              entity: 'client',
              message: `App '${app.name ?? app.appId}': grant types Idenplane does not support were not imported: ${unsupported.join(', ')}.`,
            });
          }
          if (!dryRun) {
            const isPublic =
              app.oidcConfig.authMethodType === 'OIDC_AUTH_METHOD_TYPE_NONE';
            await this.prisma.client.create({
              data: {
                realmId,
                clientId: app.oidcConfig.clientId ?? app.appId,
                name: app.name ?? app.appId,
                enabled: true,
                clientType: isPublic ? 'PUBLIC' : 'CONFIDENTIAL',
                clientSecret: app.oidcConfig.clientSecret
                  ? await this.crypto.hashSecret(app.oidcConfig.clientSecret)
                  : null,
                redirectUris: app.oidcConfig.redirectUris ?? [],
                webOrigins: [],
                grantTypes,
              },
            });
          }
          report.summary.clients.created++;
        } catch (error: unknown) {
          report.summary.clients.failed++;
          report.errors.push({
            entity: 'client',
            name: app.name ?? app.appId,
            error: (error as Error).message,
          });
        }
      }
    }
  }

  private async importUsers(
    data: ZitadelExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<void> {
    const collisions = new ImportUserCollisions(
      this.prisma,
      realmId,
      report,
      'exact',
    );
    for (const user of data.users ?? []) {
      if (user.machine) {
        report.warnings.push({
          entity: 'user',
          message: `Machine user '${user.machine.name ?? user.userId}' skipped — recreate it as a service account/NHI in Idenplane instead.`,
        });
        continue;
      }

      const username = user.username ?? user.human?.email?.email ?? user.userId;
      if (!username) {
        report.summary.users.failed++;
        report.errors.push({
          entity: 'user',
          name: 'unknown',
          error: 'No username, email, or userId',
        });
        continue;
      }

      try {
        const conflict = await collisions.check(
          username,
          user.human?.email?.email,
        );
        if (conflict) {
          collisions.skip(
            username,
            conflict.reason,
            conflict.kind === 'existingUsername',
          );
          continue;
        }
        if (!dryRun) {
          const { hash, algorithm } = this.extractZitadelPassword(user);
          await this.prisma.user.create({
            data: {
              realmId,
              username,
              email: user.human?.email?.email,
              firstName: user.human?.profile?.givenName,
              lastName: user.human?.profile?.familyName,
              enabled: !INACTIVE_STATES.includes(user.state ?? ''),
              emailVerified: user.human?.email?.isVerified ?? false,
              passwordHash: hash,
              passwordAlgorithm: algorithm,
            },
          });
        }
        collisions.accept(username, user.human?.email?.email);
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
  }

  private extractZitadelPassword(user: ZitadelUser): {
    hash: string | null;
    algorithm: string;
  } {
    const hashed = user.human?.hashedPassword;
    if (hashed?.hash && hashed.algorithm === 'bcrypt') {
      return { hash: hashed.hash, algorithm: 'bcrypt' };
    }
    return { hash: null, algorithm: 'argon2' };
  }

  private async importIdps(
    data: ZitadelExport,
    realmId: string,
    report: MigrationReport,
    dryRun: boolean,
  ): Promise<void> {
    for (const idp of data.idps ?? []) {
      const alias = idp.name ?? idp.idpId;
      let plan: IdpImportPlan;
      if (/SAML/i.test(idp.type ?? '') || idp.samlConfig) {
        // A SAML IdP: Zitadel keeps its metadata (base64 XML).
        const fromMetadata = samlFromMetadata(idp.samlConfig?.metadataXml);
        if ('reason' in fromMetadata) {
          plan = {
            skip: true,
            reason: `it is a SAML identity provider and ${fromMetadata.reason}; add it in the admin console from the IdP's metadata.`,
          };
        } else {
          const saml = fromMetadata.saml;
          if (idp.samlConfig?.withSignedRequest === true) {
            saml['signAuthnRequests'] = true;
          }
          if (/POST/i.test(idp.samlConfig?.binding ?? '')) {
            saml['ssoBinding'] = 'post';
          }
          plan = planIdpImport({
            alias,
            providerType: 'saml',
            fields: {},
            saml,
          });
        }
      } else if (!idp.oidcConfig) {
        report.summary.identityProviders.skipped++;
        report.warnings.push({
          entity: 'identity_provider',
          message: `Identity provider '${alias}' was not imported: it has no oidcConfig (type ${idp.type ?? 'unknown'}); only generic OIDC and SAML identity providers can be imported, recreate this one manually.`,
        });
        continue;
      } else {
        plan = planIdpImport({
          alias,
          providerType: 'oidc',
          fields: {
            clientId: idp.oidcConfig.clientId,
            clientSecret: idp.oidcConfig.clientSecret,
            authorizationUrl: idp.oidcConfig.authorizationEndpoint,
            tokenUrl: idp.oidcConfig.tokenEndpoint,
            issuer: idp.oidcConfig.issuer,
          },
        });
      }
      if (!reportIdpPlan(report, alias, plan)) continue;
      try {
        const existing = await this.prisma.identityProvider.findFirst({
          where: { realmId, alias },
        });
        if (existing) {
          report.summary.identityProviders.skipped++;
          continue;
        }
        if (!dryRun) {
          await this.prisma.identityProvider.create({
            data: {
              realmId,
              alias,
              displayName: alias,
              trustEmail: false,
              ...idpCreateData(plan, (secret) =>
                idpSecrets.forCreate(this.crypto, secret),
              ),
            },
          });
        }
        report.summary.identityProviders.created++;
      } catch (error: unknown) {
        report.summary.identityProviders.failed++;
        report.errors.push({
          entity: 'identity_provider',
          name: alias,
          error: (error as Error).message,
        });
      }
    }
  }

  private mapZitadelGrantTypes(grantTypes: string[]): string[] {
    const map: Record<string, string> = {
      OIDC_GRANT_TYPE_AUTHORIZATION_CODE: 'authorization_code',
      OIDC_GRANT_TYPE_IMPLICIT: 'implicit',
      OIDC_GRANT_TYPE_REFRESH_TOKEN: 'refresh_token',
      OIDC_GRANT_TYPE_DEVICE_CODE:
        'urn:ietf:params:oauth:grant-type:device_code',
    };
    return grantTypes.map((g) => map[g] ?? g).filter(Boolean);
  }
}
