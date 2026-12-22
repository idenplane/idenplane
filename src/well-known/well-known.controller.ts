import { MCP_SCOPES, mcpRealm, remoteEnabled } from '../mcp/mcp-config.js';
import { RESPONSE_MODES } from '../oauth/authorization-response.js';
import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Optional,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { CacheService } from '../cache/cache.service.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ACR_VALUES_SUPPORTED } from '../authn-core/acr.js';
import { MTLS_CONFIG, type MtlsConfig } from '../mtls/mtls-config.js';
import { SUPPORTED_GRANT_TYPES } from '../clients/grant-types.js';
import { CLIENT_ASSERTION_ALGORITHMS } from '../client-auth/client-jwks.js';
import { DPOP_SIGNING_ALGORITHMS } from '../dpop/dpop-proof.js';
import { ScopesService } from '../scopes/scopes.service.js';
import {
  PUBLISHED_KEYS,
  PUBLISHED_KEY_ORDER,
} from '../realms/signing-key-schedule.js';
import { SUPPORTED_SCOPES } from '../scopes/scopes.constants.js';
import {
  GROUPS_CLAIM,
  GROUPS_SCOPE,
} from '../scopes/group-membership-claim.js';
import { isValidClientScopeName } from '../scopes/scope-names.js';
import { realmAcceptedLocales } from '../theme/i18n.service.js';
import {
  DEFAULT_SIGNING_ALGORITHM,
  sortedAlgorithms,
} from '../crypto/signing-algorithms.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';

@ApiTags('OIDC Discovery')
@Controller()
@SkipThrottle()
@UseGuards(RealmGuard, RateLimitGuard)
@RateLimitByIp()
@Public()
export class WellKnownController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwkService: JwkService,
    private readonly cache: CacheService,
    @Optional()
    @Inject(MTLS_CONFIG)
    private readonly mtls?: Pick<MtlsConfig, 'enabled' | 'baseUrl'>,
    @Optional() private readonly scopes?: ScopesService,
  ) {}

  /**
   * RFC 8705 metadata, only when certificate client authentication is on
   * both globally and for this realm: the certificate methods, certificate-
   * bound access tokens (§3.3) and, with MTLS_BASE_URL, the endpoint aliases.
   */
  private mtlsMetadata(realm: Realm): {
    methods: string[];
    aliases: Record<string, unknown>;
    boundTokens: Record<string, unknown>;
  } {
    if (!this.mtls?.enabled || realm.mtlsClientAuthEnabled !== true) {
      return { methods: [], aliases: {}, boundTokens: {} };
    }
    const protocol = this.mtls.baseUrl
      ? `${this.mtls.baseUrl}/realms/${realm.name}/protocol/openid-connect`
      : undefined;
    return {
      methods: ['tls_client_auth', 'self_signed_tls_client_auth'],
      boundTokens: { tls_client_certificate_bound_access_tokens: true },
      aliases: protocol
        ? {
            // RFC 8705 §5: where a client presents its certificate.
            mtls_endpoint_aliases: {
              token_endpoint: `${protocol}/token`,
              introspection_endpoint: `${protocol}/token/introspect`,
              revocation_endpoint: `${protocol}/revoke`,
              userinfo_endpoint: `${protocol}/userinfo`,
              device_authorization_endpoint: `${protocol}/auth/device`,
              pushed_authorization_request_endpoint: `${protocol}/ext/par/request`,
            },
          }
        : {},
    };
  }

  // RFC 8414 allows additional metadata. Share the whole document so
  // clients trying both paths get the same issuer and capabilities.
  @Get('.well-known/oauth-authorization-server/realms/:realmName')
  @ApiOperation({ summary: 'OAuth authorization server metadata' })
  oauthMetadata(@CurrentRealm() realm: Realm) {
    if (!remoteEnabled()) throw new NotFoundException();
    return this.discovery(realm);
  }

  @Get('realms/:realmName/.well-known/openid-configuration')
  @ApiOperation({ summary: 'OpenID Connect discovery document' })
  @ApiResponse({
    status: 200,
    description: 'OpenID Connect discovery document',
  })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  async discovery(@CurrentRealm() realm: Realm) {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    const realmUrl = `${baseUrl}/realms/${realm.name}`;
    const protocolUrl = `${realmUrl}/protocol/openid-connect`;
    const mtls = this.mtlsMetadata(realm);
    // Every endpoint that authenticates a client takes the same methods.
    const clientAuthMethods = [
      'client_secret_post',
      'client_secret_basic',
      'private_key_jwt',
      'none',
      ...mtls.methods,
    ];
    const clientAuthAlgs = [...CLIENT_ASSERTION_ALGORITHMS];
    // The built-in OIDC scopes, then the realm's own client scopes.
    let scopesSupported = this.scopes
      ? await this.scopes.realmScopeNames(realm.id)
      : [...SUPPORTED_SCOPES, GROUPS_SCOPE];

    if (mcpRealm(realm)) {
      scopesSupported = [...new Set([...scopesSupported, ...MCP_SCOPES])];
    } else if (
      realm.name === 'master' &&
      scopesSupported.some((s) => MCP_SCOPES.includes(s))
    ) {
      // Hide a previous seed when switched off. Leave pre-existing realms
      // that happen to use these scope names alone.
      const seeded = await this.prisma.client.findFirst({
        where: {
          realmId: realm.id,
          registrationMetadata: { path: ['idenplaneMcp'], equals: 'server' },
        },
        select: { id: true },
      });
      if (seeded)
        scopesSupported = scopesSupported.filter(
          (s) => !MCP_SCOPES.includes(s),
        );
    }

    return {
      issuer: realmUrl,
      authorization_endpoint: `${protocolUrl}/auth`,
      token_endpoint: `${protocolUrl}/token`,
      userinfo_endpoint: `${protocolUrl}/userinfo`,
      jwks_uri: `${protocolUrl}/certs`,
      introspection_endpoint: `${protocolUrl}/token/introspect`,
      revocation_endpoint: `${protocolUrl}/revoke`,
      end_session_endpoint: `${protocolUrl}/logout`,
      // Dynamic client registration (RFC 7591 §3, RFC 8414 §2), only where
      // the realm turned it on.
      ...(realm.clientRegistrationEnabled || mcpRealm(realm)
        ? {
            registration_endpoint: `${realmUrl}/clients-registrations/openid-connect`,
          }
        : {}),
      response_types_supported: ['code'],
      response_modes_supported: [...RESPONSE_MODES],
      device_authorization_endpoint: `${protocolUrl}/auth/device`,
      // The same list a client's grantTypes is validated against.
      grant_types_supported: [...SUPPORTED_GRANT_TYPES],
      subject_types_supported: ['public'],
      // The algorithms the realm signs with: those of its active keys, RS256
      // first (OIDC Discovery 1.0 §3: RS256 MUST be included).
      id_token_signing_alg_values_supported:
        await this.signingAlgorithms(realm),
      // Only names the admin API accepts today: a name stored before the
      // rule existed is never echoed in this public document.
      scopes_supported: scopesSupported.filter(isValidClientScopeName),
      // Pushed authorization requests (RFC 9126 §5), and whether this realm
      // requires them of every client (a client can require them too).
      pushed_authorization_request_endpoint: `${protocolUrl}/ext/par/request`,
      require_pushed_authorization_requests:
        realm.requirePushedAuthorizationRequests === true,
      request_parameter_supported: true,
      request_object_signing_alg_values_supported: clientAuthAlgs,
      // The requirement is per client. References are PAR URNs only.
      require_signed_request_object: false,
      request_uri_parameter_supported: true,
      token_endpoint_auth_methods_supported: clientAuthMethods,
      token_endpoint_auth_signing_alg_values_supported: clientAuthAlgs,
      introspection_endpoint_auth_methods_supported: clientAuthMethods,
      introspection_endpoint_auth_signing_alg_values_supported: clientAuthAlgs,
      revocation_endpoint_auth_methods_supported: clientAuthMethods,
      revocation_endpoint_auth_signing_alg_values_supported: clientAuthAlgs,
      ...mtls.boundTokens,
      ...mtls.aliases,
      // RFC 9449 §5.1: DPoP proofs are accepted, signed with these.
      dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGORITHMS],
      claims_supported: [
        'sub',
        'iss',
        'aud',
        'exp',
        'iat',
        'auth_time',
        'nonce',
        'at_hash',
        'acr',
        'amr',
        'azp',
        'name',
        'email',
        'email_verified',
        'preferred_username',
        'given_name',
        'family_name',
        'updated_at',
        'realm_access',
        'resource_access',
        GROUPS_CLAIM,
      ],
      code_challenge_methods_supported: ['S256'],
      // The languages the hosted pages accept in ui_locales (OIDC Discovery
      // 1.0 §3): the realm's supported locales, or every bundled one.
      ui_locales_supported: realmAcceptedLocales(realm),
      backchannel_logout_supported: true,
      backchannel_logout_session_supported: true,
      // Step-up authentication (OIDC Core §3.1.2.1 acr_values_supported)
      acr_values_supported: ACR_VALUES_SUPPORTED,
      // Step-up endpoints
      step_up_challenge_endpoint: `${realmUrl}/step-up/challenge`,
      step_up_verify_endpoint: `${realmUrl}/step-up/verify`,
      // WebAuthn / FIDO2 support
      webauthn_registration_endpoint: `${realmUrl}/webauthn/register/options`,
      webauthn_authentication_endpoint: `${realmUrl}/webauthn/authenticate/options`,
    };
  }

  /** The algorithms of the realm's active keys, RS256 first. */
  private async signingAlgorithms(realm: Realm): Promise<string[]> {
    const keys = await this.prisma.realmSigningKey.findMany({
      where: { realmId: realm.id, active: true },
      select: { algorithm: true },
      distinct: ['algorithm'],
    });
    const algorithms = sortedAlgorithms(keys.map((k) => k.algorithm));
    return algorithms.length > 0 ? algorithms : [DEFAULT_SIGNING_ALGORITHM];
  }

  @Get('realms/:realmName/protocol/openid-connect/certs')
  @ApiOperation({ summary: 'JSON Web Key Set (JWKS)' })
  @ApiResponse({ status: 200, description: 'JSON Web Key Set' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  async certs(@CurrentRealm() realm: Realm) {
    const cached = await this.cache.getCachedJWKS<{ keys: unknown[] }>(
      realm.id,
    );
    if (cached) return cached;

    // Every published key, the current signing key first: after a rotation
    // the previous key stays here (and keeps verifying) until it is retired.
    // The key the rotation schedule published ahead of time comes last, so
    // clients have it before it signs anything.
    const keys = await this.prisma.realmSigningKey.findMany({
      where: { realmId: realm.id, ...PUBLISHED_KEYS },
      orderBy: PUBLISHED_KEY_ORDER,
    });

    // The realm default's current key leads, so a client that takes the
    // first key (against RFC 7517 §5) still gets the one that signs its
    // tokens; the order is otherwise kept (stable sort).
    const preferred = realm.defaultSigningAlg ?? DEFAULT_SIGNING_ALGORITHM;
    const ordered = [...keys].sort(
      (a, b) =>
        Number(b.active && b.algorithm === preferred) -
        Number(a.active && a.algorithm === preferred),
    );
    const jwks = await Promise.all(
      ordered.map((key) =>
        this.jwkService.publicKeyToJwk(key.publicKey, key.kid, key.algorithm),
      ),
    );

    const result = { keys: jwks };
    await this.cache.cacheJWKS(realm.id, result);

    return result;
  }
}
