import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MASTER_REALM } from '../admin-rbac/admin-access-policy.js';
import {
  API_KEY_SUBJECT_PREFIX,
  type AuthenticatedAdmin,
} from '../admin-rbac/admin-principal.service.js';
import {
  ClientCertificateSource,
  type CertificateRequest,
} from '../mtls/client-certificate.source.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { splitScopes } from '../scopes/scope-names.js';
import { TokensService } from '../tokens/tokens.service.js';

/**
 * A master-realm access token for the admin API. Only the API guard asks
 * for this credential: console sign-in, renewal and step-up must never turn
 * a delegation into a session without its scope limit.
 */
@Injectable()
export class DelegatedAdminService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
    private readonly certificates: ClientCertificateSource,
  ) {}

  async authenticate(
    token: string,
    request: CertificateRequest,
  ): Promise<AuthenticatedAdmin | null> {
    const master = await this.prisma.realm.findUnique({
      where: { name: MASTER_REALM },
    });
    if (!master?.enabled) return null;

    const { payload, user } = await this.tokens.validateUserAccessToken(
      master,
      token,
      () => this.certificates.fromRequest(request),
    );
    const baseUrl = this.config.get<string>(
      'BASE_URL',
      'http://localhost:3000',
    );
    const audience = this.config.get<string>(
      'MCP_ADMIN_API_AUDIENCE',
      'idenplane-admin-api',
    );
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    // jose checks exp when present. Require it here as well: a delegation
    // without an expiry would live beyond the token it was exchanged for.
    if (
      payload.iss !== `${baseUrl}/realms/${MASTER_REALM}` ||
      typeof payload.exp !== 'number' ||
      !audience ||
      !audiences.includes(audience) ||
      user.realmId !== master.id ||
      payload.sub !== user.id ||
      user.id.startsWith(API_KEY_SUBJECT_PREFIX)
    ) {
      return null;
    }

    const scopes = splitScopes(
      typeof payload['scope'] === 'string' ? payload['scope'] : undefined,
    );
    const write = scopes.includes('idenplane-mcp:write');
    if (!write && !scopes.includes('idenplane-mcp:read')) return null;

    const serverClientId = this.config.get<string>(
      'MCP_SERVER_CLIENT_ID',
      'idenplane-mcp-server',
    );
    const azp =
      payload['azp'] === undefined ? payload['client_id'] : payload['azp'];
    if (!serverClientId || azp !== serverClientId) return null;

    // PR 2 makes the exchange copy the subject token's azp to mcp_client_id.
    // Until then the audit trail names the authenticated MCP server.
    const app = payload['mcp_client_id'];
    const clientId = typeof app === 'string' && app ? app : serverClientId;
    const act = payload['act'];
    const actor =
      act && typeof act === 'object' && 'sub' in act ? act.sub : undefined;
    const authTime = payload['auth_time'];
    return {
      userId: user.id,
      roles: [],
      acr: typeof payload['acr'] === 'string' ? payload['acr'] : undefined,
      amr: Array.isArray(payload['amr'])
        ? payload['amr'].filter((m): m is string => typeof m === 'string')
        : undefined,
      authTime: typeof authTime === 'number' ? authTime : undefined,
      delegated: {
        scope: write ? 'write' : 'read',
        clientId,
        ...(typeof actor === 'string' && { actorClientId: actor }),
      },
    };
  }
}
