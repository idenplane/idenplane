import { Injectable } from '@nestjs/common';
import { X509Certificate } from 'node:crypto';
import {
  Prisma,
  type IdentityProvider,
  type OrganizationSsoConnection,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { EventsService } from '../events/events.service.js';
import {
  OperationType,
  ResourceType,
  type OperationTypeValue,
} from '../events/event-types.js';
import { idpSecrets } from '../identity-providers/idp-secrets.js';
import {
  SAML_UNUSED_OAUTH_COLUMNS,
  type SamlIdpConfig,
} from '../identity-providers/saml-config.js';
import { spEndpoints } from '../broker/saml/saml-sp-messages.js';
import { serverText, type ServerMessageKey } from '../theme/server-messages.js';
import {
  SsoSetupError,
  countJwksKeys,
  defaultSsoHttp,
  readOidcDiscovery,
  readSamlMetadata,
  type SsoHttp,
} from './organization-sso-setup.js';
import type {
  OrgAdminContext,
  PortalResult,
} from './organization-admin-portal.service.js';

/** Settings an organization's provider is created with (see the guide). */
const MANAGED_IDP_SETTINGS = {
  // Not trusted for email across the realm: the broker trusts it for the
  // organization's verified domains only (withOrganizationTrust).
  trustEmail: false,
  linkOnly: false,
  // The provider may not rewrite the email address of an account it is
  // linked to.
  syncUserProfile: false,
} as const;

/** The alias of the identity provider the portal makes for `slug`. */
export function managedIdpAlias(slug: string): string {
  return `org-${slug}`;
}

const done = (key: ServerMessageKey, ...args: string[]): PortalResult => ({
  ok: true,
  message: serverText(key, ...args),
});
const refused = (key: ServerMessageKey): PortalResult => ({
  ok: false,
  error: serverText(key),
});

export interface OrgSsoView {
  connection: {
    type: 'oidc' | 'saml';
    enabled: boolean;
    clientId: string;
    issuer: string;
    discoveryUrl: string;
    entityId: string;
    metadataUrl: string;
  } | null;
  /** Connections a realm administrator set up (read-only here). */
  otherConnections: Array<{ name: string; type: string; enabled: boolean }>;
  /** What the organization registers at its identity provider. */
  serviceProvider: {
    redirectUri: string;
    entityId: string;
    acsUrl: string;
    /** SAML Single Logout (both bindings), for the IdP's SP settings. */
    sloUrl: string;
    metadataUrl: string;
  };
  ssoRedirect: boolean;
  hasVerifiedDomains: boolean;
}

/**
 * The organization's own single sign-on connection, set up in the
 * organization admin portal: one realm identity provider per organization
 * (alias `org-<slug>`), made and changed only through its connection
 * (`managedIdentityProvider`). The organization never picks or touches
 * another identity provider of the realm.
 */
@Injectable()
export class OrganizationSsoPortalService {
  /** The network side (tests replace it). */
  http: SsoHttp = defaultSsoHttp;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly events: EventsService,
  ) {}

  private audit(
    ctx: OrgAdminContext,
    operationType: OperationTypeValue,
    representation: Record<string, unknown>,
  ): Promise<void> {
    return this.events.recordAdminEvent({
      realmId: ctx.realm.id,
      adminUserId: ctx.actor.id,
      operationType,
      resourceType: ResourceType.ORGANIZATION,
      resourcePath: `organizations/${ctx.organization.slug}/sso-connection`,
      representation: {
        ...representation,
        via: 'organization_admin_portal',
        actingUser: { id: ctx.actor.id, username: ctx.actor.username },
        organizationRole: ctx.role,
      },
      ipAddress: ctx.ipAddress,
      always: true,
    });
  }

  private managedConnection(
    organizationId: string,
  ): Promise<OrganizationSsoConnection | null> {
    return this.prisma.organizationSsoConnection.findFirst({
      where: { organizationId, managedIdentityProvider: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** The connection's identity provider, if it is the organization's own. */
  private async managedProvider(
    ctx: OrgAdminContext,
    connection: OrganizationSsoConnection | null,
  ): Promise<IdentityProvider | null> {
    const alias = managedIdpAlias(ctx.organization.slug);
    if (!connection || connection.identityProviderAlias !== alias) return null;
    return this.prisma.identityProvider.findUnique({
      where: { realmId_alias: { realmId: ctx.realm.id, alias } },
    });
  }

  async view(ctx: OrgAdminContext): Promise<OrgSsoView> {
    const alias = managedIdpAlias(ctx.organization.slug);
    const connections = await this.prisma.organizationSsoConnection.findMany({
      where: { organizationId: ctx.organization.id },
      orderBy: { createdAt: 'asc' },
    });
    const managed = connections.find((c) => c.managedIdentityProvider) ?? null;
    const idp = await this.managedProvider(ctx, managed);
    const config = (managed?.config ?? {}) as Record<string, unknown>;
    const saml = (idp?.samlConfig ?? null) as SamlIdpConfig | null;
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    const sp = spEndpoints(baseUrl, ctx.realm.name, alias);
    return {
      connection:
        managed && idp
          ? {
              type: idp.providerType === 'saml' ? 'saml' : 'oidc',
              enabled: managed.enabled && idp.enabled,
              clientId: idp.providerType === 'saml' ? '' : idp.clientId,
              issuer: idp.issuer ?? '',
              discoveryUrl:
                typeof config['discoveryUrl'] === 'string'
                  ? config['discoveryUrl']
                  : '',
              entityId: saml?.entityId ?? '',
              metadataUrl:
                typeof config['metadataUrl'] === 'string'
                  ? config['metadataUrl']
                  : '',
            }
          : null,
      otherConnections: connections
        .filter((c) => c !== managed)
        .map((c) => ({ name: c.name, type: c.type, enabled: c.enabled })),
      serviceProvider: {
        redirectUri: `${baseUrl}/realms/${encodeURIComponent(ctx.realm.name)}/broker/${encodeURIComponent(alias)}/callback`,
        entityId: sp.entityId,
        acsUrl: sp.acsUrl,
        sloUrl: sp.sloUrl,
        metadataUrl: sp.metadataUrl,
      },
      ssoRedirect: ctx.organization.ssoRedirectByEmailDomain,
      hasVerifiedDomains: ctx.organization.verifiedDomains.length > 0,
    };
  }

  /**
   * Writes the organization's provider and its connection. The alias is
   * the organization's; a provider of the realm with that alias that is not
   * the organization's own is never taken over.
   */
  private async store(
    ctx: OrgAdminContext,
    type: 'oidc' | 'saml',
    provider: Omit<
      Prisma.IdentityProviderUncheckedCreateInput,
      'realmId' | 'alias'
    >,
    connectionConfig: Record<string, string>,
  ): Promise<PortalResult> {
    const alias = managedIdpAlias(ctx.organization.slug);
    const connection = await this.managedConnection(ctx.organization.id);
    const existing = await this.prisma.identityProvider.findUnique({
      where: { realmId_alias: { realmId: ctx.realm.id, alias } },
      select: { id: true },
    });
    const ours = !!connection && connection.identityProviderAlias === alias;
    if (existing && !ours) return refused('msgOrgSsoAliasTaken');

    const name = `${ctx.organization.displayName ?? ctx.organization.name} SSO`;
    await this.prisma.$transaction(async (tx) => {
      if (existing) {
        await tx.identityProvider.update({
          where: { id: existing.id },
          data: provider,
        });
      } else {
        await tx.identityProvider.create({
          data: { ...provider, realmId: ctx.realm.id, alias },
        });
      }
      if (connection) {
        await tx.organizationSsoConnection.update({
          where: { id: connection.id },
          data: {
            type,
            identityProviderAlias: alias,
            config: connectionConfig,
          },
        });
      } else {
        await tx.organizationSsoConnection.create({
          data: {
            organizationId: ctx.organization.id,
            type,
            name: name.slice(0, 128),
            enabled: true,
            identityProviderAlias: alias,
            managedIdentityProvider: true,
            config: connectionConfig,
          },
        });
      }
    });
    await this.audit(
      ctx,
      connection ? OperationType.UPDATE : OperationType.CREATE,
      { type, alias, ...connectionConfig },
    );
    return done('msgOrgSsoSaved');
  }

  async saveOidc(
    ctx: OrgAdminContext,
    input: {
      discoveryUrl?: unknown;
      clientId?: unknown;
      clientSecret?: unknown;
    },
  ): Promise<PortalResult> {
    const clientId =
      typeof input.clientId === 'string' ? input.clientId.trim() : '';
    const clientSecret =
      typeof input.clientSecret === 'string' ? input.clientSecret : '';
    if (!clientId || clientId.length > 255 || clientSecret.length > 2048) {
      return refused('msgOrgSsoClientRequired');
    }
    // An empty secret keeps the saved one, which only an OIDC provider has.
    const current = await this.managedProvider(
      ctx,
      await this.managedConnection(ctx.organization.id),
    );
    if (!clientSecret && current?.providerType !== 'oidc') {
      return refused('msgOrgSsoClientRequired');
    }

    let endpoints;
    try {
      endpoints = await readOidcDiscovery(input.discoveryUrl, this.http);
    } catch (err) {
      if (err instanceof SsoSetupError) return refused(err.key);
      throw err;
    }
    return this.store(
      ctx,
      'oidc',
      {
        displayName: ctx.organization.displayName ?? ctx.organization.name,
        enabled: current?.enabled ?? true,
        providerType: 'oidc',
        clientId,
        clientSecret: clientSecret
          ? idpSecrets.forCreate(this.crypto, clientSecret)
          : current!.clientSecret,
        authorizationUrl: endpoints.authorizationUrl,
        tokenUrl: endpoints.tokenUrl,
        userinfoUrl: endpoints.userinfoUrl,
        jwksUrl: endpoints.jwksUrl,
        issuer: endpoints.issuer,
        defaultScopes: 'openid email profile',
        samlConfig: Prisma.DbNull,
        ...MANAGED_IDP_SETTINGS,
      },
      { discoveryUrl: endpoints.discoveryUrl, issuer: endpoints.issuer },
    );
  }

  async saveSaml(
    ctx: OrgAdminContext,
    input: { metadataUrl?: unknown; metadataXml?: unknown },
  ): Promise<PortalResult> {
    let setup;
    try {
      setup = await readSamlMetadata(
        { url: input.metadataUrl, xml: input.metadataXml },
        this.http,
      );
    } catch (err) {
      if (err instanceof SsoSetupError) return refused(err.key);
      throw err;
    }
    const current = await this.managedProvider(
      ctx,
      await this.managedConnection(ctx.organization.id),
    );
    return this.store(
      ctx,
      'saml',
      {
        displayName: ctx.organization.displayName ?? ctx.organization.name,
        enabled: current?.enabled ?? true,
        providerType: 'saml',
        ...SAML_UNUSED_OAUTH_COLUMNS,
        clientSecret: idpSecrets.forCreate(this.crypto, ''),
        samlConfig: setup.config as unknown as Prisma.InputJsonValue,
        ...MANAGED_IDP_SETTINGS,
      },
      {
        entityId: setup.config.entityId,
        ...(setup.metadataUrl ? { metadataUrl: setup.metadataUrl } : {}),
      },
    );
  }

  /**
   * Checks the saved connection against the provider as it is now: for
   * OpenID Connect, the discovery document still names the saved endpoints
   * and the provider publishes signing keys; for SAML, the certificates
   * have not expired and the metadata (when it came from a URL) still names
   * the saved entity ID and sign-in URL. Nothing is changed.
   */
  async test(ctx: OrgAdminContext): Promise<PortalResult> {
    const connection = await this.managedConnection(ctx.organization.id);
    const idp = await this.managedProvider(ctx, connection);
    if (!connection || !idp) return refused('msgOrgSsoNotConfigured');
    const config = connection.config as Record<string, unknown>;
    try {
      if (idp.providerType === 'saml') {
        const saml = idp.samlConfig as unknown as SamlIdpConfig;
        const now = Date.now();
        for (const pem of saml.signingCertificates) {
          if (new X509Certificate(pem).validToDate.getTime() < now) {
            return refused('msgOrgSsoTestCertExpired');
          }
        }
        if (typeof config['metadataUrl'] === 'string') {
          const fresh = await readSamlMetadata(
            { url: config['metadataUrl'] },
            this.http,
          );
          if (
            fresh.config.entityId !== saml.entityId ||
            fresh.config.ssoUrl !== saml.ssoUrl
          ) {
            return refused('msgOrgSsoTestChanged');
          }
        }
        return done('msgOrgSsoTestPassed');
      }
      const fresh = await readOidcDiscovery(
        typeof config['discoveryUrl'] === 'string'
          ? config['discoveryUrl']
          : idp.issuer,
        this.http,
      );
      if (
        fresh.issuer !== idp.issuer ||
        fresh.authorizationUrl !== idp.authorizationUrl ||
        fresh.tokenUrl !== idp.tokenUrl ||
        fresh.jwksUrl !== idp.jwksUrl
      ) {
        return refused('msgOrgSsoTestChanged');
      }
      if ((await countJwksKeys(fresh.jwksUrl, this.http)) === 0) {
        return refused('msgOrgSsoTestKeysFailed');
      }
      return done('msgOrgSsoTestPassed');
    } catch (err) {
      if (err instanceof SsoSetupError) return refused(err.key);
      throw err;
    }
  }

  async setEnabled(ctx: OrgAdminContext, on: boolean): Promise<PortalResult> {
    const connection = await this.managedConnection(ctx.organization.id);
    const idp = await this.managedProvider(ctx, connection);
    if (!connection || !idp) return refused('msgOrgSsoNotConfigured');
    await this.prisma.$transaction([
      this.prisma.organizationSsoConnection.update({
        where: { id: connection.id },
        data: { enabled: on },
      }),
      this.prisma.identityProvider.update({
        where: { id: idp.id },
        data: { enabled: on },
      }),
    ]);
    await this.audit(ctx, OperationType.UPDATE, { enabled: on });
    return done(on ? 'msgOrgSsoEnabled' : 'msgOrgSsoDisabled');
  }

  /**
   * Deletes the connection and the organization's provider (and with it the
   * links of the accounts that signed in through it; the accounts stay).
   */
  async remove(ctx: OrgAdminContext): Promise<PortalResult> {
    const connection = await this.managedConnection(ctx.organization.id);
    if (!connection) return refused('msgOrgSsoNotConfigured');
    const idp = await this.managedProvider(ctx, connection);
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationSsoConnection.delete({
        where: { id: connection.id },
      });
      if (idp) await tx.identityProvider.delete({ where: { id: idp.id } });
    });
    await this.audit(ctx, OperationType.DELETE, {
      alias: connection.identityProviderAlias,
    });
    return done('msgOrgSsoDeleted');
  }

  /** Home-realm discovery for the organization's verified domains. */
  async setRedirect(ctx: OrgAdminContext, on: boolean): Promise<PortalResult> {
    await this.prisma.organization.update({
      where: { id: ctx.organization.id },
      data: { ssoRedirectByEmailDomain: on },
    });
    await this.audit(ctx, OperationType.UPDATE, {
      ssoRedirectByEmailDomain: on,
    });
    return done(on ? 'msgOrgSsoRedirectOn' : 'msgOrgSsoRedirectOff');
  }
}
