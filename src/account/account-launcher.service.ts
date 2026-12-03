import { Injectable } from '@nestjs/common';
import type { Realm, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { AuthzDecisionService } from '../authorization/authz-decision.service.js';
import {
  enforcementAllows,
  enforcementEnabled,
  TOKEN_ISSUANCE_ACTION,
} from '../authorization/policy-enforcement.js';
import {
  proxyLaunchUrl,
  userMayUseProxyApplication,
} from '../proxy-auth/proxy-access.js';
import { isClientBaseUrl } from '../clients/client-base-url.js';

/** One entry of the account console's "My applications" page. */
export interface LaunchableApplicationView {
  name: string;
  description: string | null;
  /** Where the link opens the application: an absolute http(s) URL. */
  url: string;
  /** A forward-auth (proxy) application, or an OIDC client with a home URL. */
  kind: 'proxy' | 'client';
}

/** At most this many applications are listed. */
const MAX_LISTED_APPLICATIONS = 200;

/**
 * The applications a signed-in user may open, for the account console's
 * "My applications" page:
 *
 * - forward-auth (proxy) applications that are enabled, whose client is
 *   enabled, and whose access rules (`allowedRoles`, `allowedGroups`) let
 *   the user in, linked to their first allowed return URL;
 * - other enabled clients with a home URL (`baseUrl`).
 *
 * A client that checks the realm's authorization policies at token issuance
 * (`policyEnforcementMode`) is listed only when they would let the user get
 * its tokens. The page only lists: opening an application still goes
 * through its own sign-in and every check there.
 */
@Injectable()
export class AccountLauncherService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookups: CachedLookupsService,
    private readonly customAttributes: CustomAttributesService,
    private readonly decisions: AuthzDecisionService,
  ) {}

  async listApplications(
    realm: Realm,
    user: User,
  ): Promise<LaunchableApplicationView[]> {
    const [proxies, clients] = await Promise.all([
      this.prisma.proxyApplication.findMany({
        where: { realmId: realm.id, enabled: true, client: { enabled: true } },
        select: {
          name: true,
          allowedRedirectUris: true,
          allowedRoles: true,
          allowedGroups: true,
          client: {
            select: {
              clientId: true,
              description: true,
              policyEnforcementMode: true,
            },
          },
        },
        orderBy: { name: 'asc' },
        take: MAX_LISTED_APPLICATIONS,
      }),
      this.prisma.client.findMany({
        where: {
          realmId: realm.id,
          enabled: true,
          baseUrl: { not: null },
          // A proxy application's client is listed as the application.
          proxyApplications: { none: {} },
        },
        select: {
          clientId: true,
          name: true,
          description: true,
          baseUrl: true,
          policyEnforcementMode: true,
        },
        orderBy: { clientId: 'asc' },
        take: MAX_LISTED_APPLICATIONS,
      }),
    ]);

    const deps = {
      prisma: this.prisma,
      lookups: this.lookups,
      customAttributes: this.customAttributes,
    };
    const listed: LaunchableApplicationView[] = [];

    for (const app of proxies) {
      const url = proxyLaunchUrl(app.allowedRedirectUris);
      if (!url) continue;
      if (!(await userMayUseProxyApplication(deps, app, user))) continue;
      if (!(await this.policiesAllow(realm, app.client, user.id))) continue;
      listed.push({
        name: app.name,
        description: app.client.description,
        url,
        kind: 'proxy',
      });
    }

    for (const client of clients) {
      // Checked when it was saved; checked again as it becomes a link.
      if (!isClientBaseUrl(client.baseUrl)) continue;
      if (!(await this.policiesAllow(realm, client, user.id))) continue;
      listed.push({
        name: client.name || client.clientId,
        description: client.description,
        url: client.baseUrl,
        kind: 'client',
      });
    }

    return listed.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Whether the realm's policies would let the user get the client's tokens
   * (see ClientAccessPolicyService), without recording a refusal: listing
   * is not an attempt to sign in.
   */
  private async policiesAllow(
    realm: Realm,
    client: { clientId: string; policyEnforcementMode: string },
    userId: string,
  ): Promise<boolean> {
    const mode = client.policyEnforcementMode;
    if (!enforcementEnabled(mode)) return true;
    const outcome = await this.decisions.decideForUser(
      realm,
      userId,
      [
        {
          action: TOKEN_ISSUANCE_ACTION,
          resource: { type: 'client', id: client.clientId },
        },
      ],
      { clientId: client.clientId },
    );
    const decision = outcome?.results[0]?.decision;
    return decision !== undefined && enforcementAllows(mode, decision);
  }
}
