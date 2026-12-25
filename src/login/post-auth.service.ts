import { mcpKind } from '../mcp/mcp-config.js';
import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import {
  DEVICE_REQUEST_COOKIE,
  ORG_REAUTH_COOKIE,
  isOrgPortalPath,
  SAML_REQUEST_COOKIE,
} from '../authn-core/cookies.js';
import type { Client, Realm, User } from '@prisma/client';
import {
  authorizationResponse,
  type AuthorizationFormPost,
} from '../oauth/authorization-response.js';
import {
  OAuthService,
  type SatisfiedAuthContext,
} from '../oauth/oauth.service.js';
import { checkRememberedConsent } from '../consent/consent-preferences.js';
import { ConsentService } from '../consent/consent.service.js';
import { ACR_PASSWORD, satisfiesAcr } from '../authn-core/acr.js';
import type { AuthContext } from '../authn-core/auth-context.js';
import type { AuthorizeParams } from '../authn-core/oauth-params.js';
import {
  UNMET_AUTHENTICATION_REQUIREMENTS,
  isEnforceAcrOnFreshLoginEnabled,
} from '../authn-core/acr-enforcement.js';
import {
  essentialAcrFromClaimsParam,
  meetsEssentialAcr,
} from '../authn-core/flow-assurance.js';

/** An authorization error sent to the client using its requested response mode. */
export function authorizationError(
  oauthParams: Record<string, string>,
  error: string,
  description: string,
): string | AuthorizationFormPost {
  const result = authorizationResponse(
    oauthParams['redirect_uri'],
    oauthParams['response_mode'],
    { error, error_description: description },
    oauthParams['state'],
  );
  return result.formPost ?? result.redirectUrl;
}

/**
 * What a completed sign-in leads to once its session exists: the account
 * page (or a pending SAML request or device verification), an error for a client whose required ACR was not met, the consent
 * screen, or the authorization code.
 */
@Injectable()
export class PostAuthService {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly consentService: ConsentService,
  ) {}

  /**
   * Where to send the browser after a sign-in that satisfied `authContext`.
   *
   * @param client the client of the OAuth request, already validated against
   *   `oauthParams`, or null when the sign-in was not for a client.
   * @returns a redirect URL or the fields to POST to the client.
   */
  async continueAuthorization(
    realm: Realm,
    user: User,
    client: Client | null | undefined,
    oauthParams: Record<string, string>,
    authContext: AuthContext,
    req?: Request,
  ): Promise<string | AuthorizationFormPost> {
    if (!client) {
      const cookies = req?.cookies as
        Record<string, string | undefined> | undefined;
      // A SAML service provider's request waits for this sign-in: answer it.
      if (cookies?.[SAML_REQUEST_COOKIE]) {
        return `/realms/${realm.name}/protocol/saml/resume`;
      }
      // A device verification (RFC 8628) waits for it: back to its
      // confirmation screen.
      if (cookies?.[DEVICE_REQUEST_COOKIE]) {
        return `/realms/${realm.name}/device/continue`;
      }
      // The organization admin portal asked the user to sign in again
      // before a sensitive change: back to its page.
      const orgReturn = cookies?.[ORG_REAUTH_COOKIE];
      if (isOrgPortalPath(realm.name, orgReturn)) return orgReturn as string;
      return `/realms/${realm.name}/account`;
    }

    // Fix auth_time now, when the user has just authenticated, so a consent
    // screen in between does not move it to the moment they click Allow.
    const authTime = authContext.authTime ?? new Date();
    const context: SatisfiedAuthContext = { ...authContext, authTime };

    // The client's own policy: a sign-in weaker than its required ACR never
    // yields a code for it (the session still exists for other clients).
    if (
      client.requiredAcr &&
      !satisfiesAcr(authContext.acr ?? ACR_PASSWORD, client.requiredAcr)
    ) {
      return authorizationError(
        oauthParams,
        UNMET_AUTHENTICATION_REQUIREMENTS,
        'This application requires a stronger sign-in method',
      );
    }

    // With ENFORCE_ACR_ON_FRESH_LOGIN, an essential `acr` the sign-in did
    // not reach never yields a code (OIDC Core §5.5.1.1).
    if (isEnforceAcrOnFreshLoginEnabled()) {
      const essential = essentialAcrFromClaimsParam(oauthParams['claims']);
      if (essential && !meetsEssentialAcr(authContext.acr, essential)) {
        return authorizationError(
          oauthParams,
          UNMET_AUTHENTICATION_REQUIREMENTS,
          'The requested authentication level could not be met',
        );
      }
    }

    // prompt=consent asks again even when consent was given before.
    const connector = mcpKind(client) === 'connector';
    const forceConsent =
      connector || (oauthParams['prompt'] ?? '').split(' ').includes('consent');
    const managed = client.requireConsent || forceConsent;
    const declines = managed
      ? undefined
      : await this.consentService.authorizationDeclines(
          realm.id,
          user.id,
          client.id,
        );
    if (managed || declines) {
      const targets = await this.oauthService.checkTargets(
        realm,
        client,
        oauthParams,
      );
      if (targets.error !== undefined)
        return authorizationError(
          oauthParams,
          targets.error,
          targets.description,
        );
      const { effective, approved } = await checkRememberedConsent(
        this.consentService,
        this.oauthService,
        {
          realm,
          client,
          userId: user.id,
          params: oauthParams,
          resolved: targets.scope,
          force: forceConsent,
          declines,
        },
      );

      if (!approved) {
        if (oauthParams['prompt']?.split(' ').includes('none'))
          return authorizationError(
            oauthParams,
            'consent_required',
            'User consent is required',
          );
        const reqId = await this.consentService.storeConsentRequest({
          userId: user.id,
          clientId: client.id,
          clientName: client.name ?? client.clientId,
          ...(connector && {
            mcpRedirectHost: new URL(oauthParams['redirect_uri']).host,
          }),
          realmName: realm.name,
          scopes: effective,
          oauthParams,
          // Carry the satisfied auth context across the consent round-trip so
          // the code issued after consent reflects the real acr/amr.
          satisfiedAcr: context.acr,
          amr: context.amr,
          authTime: authTime.toISOString(),
        });
        return `/realms/${realm.name}/consent?req=${reqId}`;
      }
      if (effective.length && !approved.length)
        return authorizationError(
          oauthParams,
          'access_denied',
          'User denied the consent request',
        );
      context.approvedScopes = approved;
    }

    const result = await this.oauthService.authorizeWithUser(
      realm,
      user,
      oauthParams as unknown as AuthorizeParams,
      context,
    );
    return result.formPost ?? result.redirectUrl;
  }
}
