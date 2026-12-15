import {
  Controller,
  ForbiddenException,
  Get,
  Post,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { JWTPayload } from 'jose';
import { DelegatedAdminService } from '../../admin-auth/delegated-admin.service.js';
import { AdminPrincipalService } from '../../admin-rbac/admin-principal.service.js';
import { ACR_MFA, ACR_PASSWORD } from '../../authn-core/acr.js';
import { JwkService, type GeneratedKeyPair } from '../../crypto/jwk.service.js';
import { DpopTokenError } from '../../dpop/dpop-binding.js';
import { CertificateBindingError } from '../../mtls/certificate-binding.js';
import { TokensService } from '../../tokens/tokens.service.js';
import {
  AdminMfaExempt,
  AdminScope,
  AdminSensitiveRead,
} from '../decorators/admin-access.decorator.js';
import { AdminApiKeyGuard } from './admin-api-key.guard.js';
import {
  AdminAuthorizationGuard,
  type AuthorizedAdminRequest,
} from './admin-authorization.guard.js';

@Controller('admin')
class AdminRoutes {
  @Get('realms/:realmName/users')
  users() {}

  @Post('realms/:realmName/users')
  create() {}

  @Get('realms/:realmName/clients/:clientId/secret')
  @AdminSensitiveRead()
  secret() {}

  @Get('realms/:realmName/export')
  @AdminScope('global')
  @AdminSensitiveRead()
  exportRealm() {}

  @Get('admin-accounts')
  @AdminScope('global')
  accounts() {}

  @Get('api-keys')
  @AdminScope('global')
  keys() {}

  @Get('system/version')
  @AdminScope('global')
  system() {}

  @Get('auth/me')
  @AdminScope('self')
  @AdminMfaExempt('always')
  me() {}

  @Post('auth/step-up')
  @AdminScope('self')
  stepUp() {}
}

/**
 * Both global guards, with the real UserInfo verifier and role loader.
 * Only the lookups and the first (console JWT) attempt are stubbed. In
 * particular, the signed token is the same before and after a role change.
 */
describe('delegated admin guards', () => {
  const jwk = new JwkService();
  const master = { id: 'master-id', name: 'master', enabled: true };
  const user = { id: 'user-1', realmId: master.id, enabled: true };
  const serverClientId = 'idenplane-mcp-server';
  const issuer = 'https://id.example.test/realms/master';
  let key: GeneratedKeyPair;
  let token: string;
  let env: Record<string, string>;
  let auth: AdminApiKeyGuard;
  let authorize: AdminAuthorizationGuard;
  let profile: jest.Mock;
  let current: jest.Mock;
  let session: jest.Mock;
  let revoked: jest.Mock;
  let denied: jest.Mock;

  const sign = (claims: JWTPayload = {}, ttl = 300) =>
    jwk.signJwt(
      {
        typ: 'Bearer',
        iss: issuer,
        sub: user.id,
        aud: 'idenplane-admin-api',
        azp: serverClientId,
        scope: 'idenplane-mcp:write',
        sid: 'session-1',
        acr: ACR_PASSWORD,
        amr: ['pwd'],
        auth_time: 123,
        realm_access: { roles: ['super-admin'] },
        ...claims,
      },
      key.privateKeyPem,
      key.kid,
      ttl,
      undefined,
      undefined,
      { expiresAt: Math.floor(Date.now() / 1000) + ttl },
    );

  function account(roles: string[], enrolled = false) {
    return {
      ...user,
      username: 'sample',
      userRoles: roles.map((name) => ({
        role: { name, realmId: master.id, clientId: null },
      })),
      adminRealmAssignments: [{ realmId: 'a', realm: { name: 'a' } }],
      userCredentials: enrolled ? [{ id: 'totp' }] : [],
      webAuthnCredentials: [],
    };
  }

  function call(handler: keyof AdminRoutes = 'users', realmName = 'a') {
    const request = {
      path: '/admin/example',
      method: ['create', 'stepUp'].includes(handler) ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}` },
      params: { realmName },
    } as unknown as AuthorizedAdminRequest;
    const context = {
      getType: () => 'http',
      getHandler: () => AdminRoutes.prototype[handler],
      getClass: () => AdminRoutes,
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({}),
      }),
    } as unknown as ExecutionContext;
    return { request, context };
  }

  async function run(handler: keyof AdminRoutes = 'users', realm = 'a') {
    const { context, request } = call(handler, realm);
    await auth.canActivate(context);
    await authorize.canActivate(context);
    // A second @UseGuards(AdminApiKeyGuard) must keep the resolved roles.
    await auth.canActivate(context);
    return request.adminUser;
  }

  beforeAll(async () => {
    key = await jwk.generateRsaKeyPair();
  });

  beforeEach(async () => {
    env = {
      BASE_URL: 'https://id.example.test',
      MCP_REMOTE_ENABLED: 'true',
      ADMIN_MFA_REQUIRED: 'false',
    };
    const config = {
      get: (name: string, fallback?: string) => env[name] ?? fallback,
    } as unknown as ConfigService;
    const reflector = new Reflector();
    profile = jest.fn().mockResolvedValue(user);
    current = jest.fn().mockResolvedValue(account(['super-admin']));
    session = jest.fn().mockResolvedValue(true);
    revoked = jest.fn().mockResolvedValue(false);
    denied = jest.fn().mockResolvedValue(undefined);
    const prisma = {
      realm: {
        findUnique: async ({ where }: { where: { name: string } }) =>
          where.name === 'master'
            ? master
            : { id: where.name, name: where.name },
      },
      user: { findFirst: current },
    } as never;
    const tokens = new TokensService(
      {
        verificationKey: async (id: string) =>
          id === master.id
            ? { publicKey: key.publicKeyPem, algorithm: 'RS256' }
            : null,
        sessionExists: session,
        userProfile: profile,
      } as never,
      prisma,
      {} as never,
      jwk,
      {} as never,
      { isBlacklisted: revoked } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    auth = new AdminApiKeyGuard(
      config,
      reflector,
      {
        validateAdminToken: jest
          .fn()
          .mockRejectedValue(new UnauthorizedException()),
      } as never,
      {} as never,
      undefined,
      new DelegatedAdminService(config, prisma, tokens, {
        fromRequest: () => null,
      } as never),
    );
    authorize = new AdminAuthorizationGuard(
      reflector,
      new AdminPrincipalService(prisma, config),
      undefined,
      { recordDelegatedDenial: denied } as never,
    );
    token = await sign();
  });

  it('accepts an audience array, prefers write and keeps the actor and factors', async () => {
    env.MCP_ADMIN_API_AUDIENCE = 'custom-api';
    token = await sign({
      aud: ['elsewhere', 'custom-api'],
      scope: 'openid idenplane-mcp:read idenplane-mcp:write',
      act: { sub: 'actor' },
    });
    const { request, context } = call();
    await auth.canActivate(context);
    expect(request.adminUser).toEqual({
      userId: user.id,
      roles: [],
      acr: ACR_PASSWORD,
      amr: ['pwd'],
      authTime: 123,
      delegated: {
        scope: 'write',
        clientId: serverClientId,
        actorClientId: 'actor',
      },
    });
    expect(current).not.toHaveBeenCalled();
  });

  it('reads client_id without azp and checks the switch on the next request', async () => {
    env.MCP_SERVER_CLIENT_ID = 'app';
    token = await sign({
      azp: undefined,
      client_id: 'app',
      scope: 'idenplane-mcp:read',
    });
    expect((await run())?.delegated).toEqual({
      scope: 'read',
      clientId: 'app',
    });
    env.MCP_REMOTE_ENABLED = 'false';
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
    delete env.MCP_REMOTE_ENABLED;
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
    expect(profile).toHaveBeenCalledTimes(1);
  });

  it.each([
    { aud: 'idenplane-admin-api-other' },
    { iss: 'https://id.example.test/realms/other' },
    { scope: undefined },
    { scope: 'idenplane-mcp:read-more' },
    { typ: 'ID' },
    { azp: undefined },
    { azp: 'other-server' },
    {
      azp: 'other-server',
      client_id: serverClientId,
      mcp_client_id: serverClientId,
    },
    { azp: undefined, client_id: 'other-server' },
  ])('refuses mismatched claims %j', async (claims) => {
    token = await sign(claims);
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('audits the AI application named by the trusted server', async () => {
    token = await sign({ mcp_client_id: 'public-app' });
    expect((await run())?.delegated?.clientId).toBe('public-app');
    await expect(run('accounts')).rejects.toBeInstanceOf(ForbiddenException);
    expect(denied).toHaveBeenCalledWith(
      {
        adminUserId: user.id,
        delegation: { via: 'mcp', clientId: 'public-app' },
      },
      expect.anything(),
    );
  });

  it('refuses a signature made by a different realm', async () => {
    const other = await jwk.generateRsaKeyPair();
    token = await jwk.signJwt(
      {
        typ: 'Bearer',
        iss: issuer,
        sub: user.id,
        aud: 'idenplane-admin-api',
        azp: serverClientId,
        scope: 'idenplane-mcp:read',
      },
      other.privateKeyPem,
      key.kid,
      300,
    );
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
    expect(profile).not.toHaveBeenCalled();
  });

  it('refuses expired, revoked and ended-session tokens', async () => {
    token = await sign({}, -10);
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
    token = await sign();
    revoked.mockResolvedValueOnce(true);
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
    session.mockResolvedValueOnce(false);
    await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('requires an enabled user in master', async () => {
    for (const result of [
      null,
      { ...user, enabled: false },
      { ...user, realmId: 'b' },
    ]) {
      profile.mockResolvedValueOnce(result);
      await expect(run()).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });

  it('never accepts a bound token without its proof', async () => {
    token = await sign({ cnf: { jkt: 'key' } });
    await expect(run()).rejects.toBeInstanceOf(DpopTokenError);
    token = await sign({ cnf: { 'x5t#S256': 'hash' } });
    await expect(run()).rejects.toBeInstanceOf(CertificateBindingError);
  });

  it('checks live assignments and role removal on the same token', async () => {
    current.mockResolvedValue(account(['realm-admin']));
    expect((await run('create'))?.roles).toEqual(['realm-admin']);
    await expect(run('create', 'b')).rejects.toBeInstanceOf(ForbiddenException);
    current.mockResolvedValue(account([]));
    await expect(run()).rejects.toBeInstanceOf(ForbiddenException);
    expect(denied).toHaveBeenCalledWith(
      {
        adminUserId: user.id,
        delegation: { via: 'mcp', clientId: serverClientId },
      },
      expect.objectContaining({ reason: 'no admin role' }),
    );
  });

  it('does not give a viewer write access or a read token secrets', async () => {
    current
      .mockResolvedValueOnce(account(['view-only']))
      .mockResolvedValueOnce(account(['view-only']));
    expect((await run())?.roles).toEqual(['view-only']);
    await expect(run('create')).rejects.toBeInstanceOf(ForbiddenException);
    token = await sign({ scope: 'idenplane-mcp:read' });
    await expect(run('secret')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(run('create')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each(['accounts', 'keys', 'system', 'stepUp'] as const)(
    'refuses a super-admin with write scope on %s and audits it',
    async (handler) => {
      await expect(run(handler)).rejects.toThrow(
        'not allowed through an AI connector',
      );
      expect(denied).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses all access to master, including global exports', async () => {
    await expect(run('users', 'master')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(run('create', 'master')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(run('exportRealm', 'master')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(run('exportRealm', 'a')).resolves.toBeDefined();
  });

  it('applies the console enrolment and second-factor decisions', async () => {
    env.ADMIN_MFA_REQUIRED = 'true';
    await expect(run()).rejects.toBeInstanceOf(ForbiddenException);
    await expect(run('me')).rejects.toBeInstanceOf(ForbiddenException);
    current.mockResolvedValue(account(['super-admin'], true));
    await expect(run()).rejects.toBeInstanceOf(ForbiddenException);
    token = await sign({ acr: ACR_MFA, amr: ['pwd', 'otp'] });
    await expect(run()).resolves.toMatchObject({ acr: ACR_MFA });
  });
});
