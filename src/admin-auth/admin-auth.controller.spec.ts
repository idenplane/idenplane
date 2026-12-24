import {
  UnauthorizedException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { AdminAuthController } from './admin-auth.controller.js';
import { resetTrustedProxyConfig } from '../common/utils/proxy-ip.util.js';

/** Build a minimal Express-like mock for req / res used by the login handler. */
function makeReqRes(
  overrides: Partial<{ ip: string; forwardedFor: string }> = {},
) {
  const req: any = {
    headers: overrides.forwardedFor
      ? { 'x-forwarded-for': overrides.forwardedFor }
      : {},
    socket: { remoteAddress: overrides.ip ?? '127.0.0.1' },
    cookies: {},
  };
  const headers: Record<string, string> = {};
  const cookies: Record<string, string> = {};
  const res: any = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
    cookie: (name: string, value: string) => {
      cookies[name] = value;
    },
    clearCookie: (name: string) => {
      delete cookies[name];
    },
    _headers: headers,
    _cookies: cookies,
  };
  return { req, res };
}

describe('AdminAuthController', () => {
  let controller: AdminAuthController;
  let adminAuthService: {
    login: jest.Mock;
    renewSignIn: jest.Mock;
    revokeToken: jest.Mock;
    refreshAdminSession: jest.Mock;
  };
  let configService: { get: jest.Mock };
  let principals: { realmNames: jest.Mock };
  let adminMfa: { policy: jest.Mock };

  beforeEach(() => {
    // Ensure no leftover TRUSTED_PROXIES env from other tests
    delete process.env['TRUSTED_PROXIES'];
    resetTrustedProxyConfig();
    adminAuthService = {
      login: jest.fn(),
      renewSignIn: jest.fn(),
      revokeToken: jest.fn(),
      refreshAdminSession: jest.fn(),
    };
    configService = { get: jest.fn() };
    principals = { realmNames: jest.fn().mockResolvedValue([]) };
    adminMfa = {
      policy: jest
        .fn()
        .mockResolvedValue({ required: true, source: 'setting' }),
    };
    controller = new AdminAuthController(
      adminAuthService as any,
      configService as any,
      principals as any,
      adminMfa as any,
    );
  });

  afterEach(() => {
    delete process.env['TRUSTED_PROXIES'];
    resetTrustedProxyConfig();
  });

  describe('changePassword', () => {
    const body = { currentPassword: 'old', newPassword: 'new' };

    it('refuses an API key even when it has a session token', async () => {
      const { req, res } = makeReqRes();
      req.adminUser = { userId: 'api-key:admin', roles: ['super-admin'] };
      req.adminPrincipal = { kind: 'api-key' };
      await expect(
        controller.changePassword(body, req, res),
      ).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining('API key'),
      });
      expect(adminAuthService.renewSignIn).not.toHaveBeenCalled();
    });

    it('refuses a client acting on behalf of an admin', async () => {
      const { req, res } = makeReqRes();
      req.adminUser = {
        userId: 'u1',
        roles: ['super-admin'],
        delegated: { scope: 'write', clientId: 'connector' },
      };
      req.adminPrincipal = { kind: 'user' };
      await expect(
        controller.changePassword(body, req, res),
      ).rejects.toMatchObject({ status: 403 });
      expect(adminAuthService.renewSignIn).not.toHaveBeenCalled();
    });

    it('requests step-up for a stale factor and accepts a recent check', async () => {
      const { req, res } = makeReqRes();
      const now = Math.floor(Date.now() / 1000);
      req.adminUser = {
        userId: 'u1',
        roles: ['view-only'],
        acr: 'urn:idenplane:acr:mfa',
        authTime: now - 901,
      };
      req.adminPrincipal = { kind: 'user', mfaEnrolled: true };
      await expect(
        controller.changePassword(body, req, res),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'admin_recent_mfa_required' },
      });
      expect(adminAuthService.renewSignIn).not.toHaveBeenCalled();
      req.adminUser.authTime = now;
      const token = {
        access_token: 'rotated',
        token_type: 'Bearer',
        expires_in: 120,
      };
      adminAuthService.renewSignIn.mockResolvedValue({
        ...token,
        rateLimitHeaders: { 'X-RateLimit-Remaining': '2' },
      });
      const cookie = jest.spyOn(res, 'cookie');
      await expect(controller.changePassword(body, req, res)).resolves.toEqual(
        token,
      );
      expect(adminAuthService.renewSignIn).toHaveBeenCalledWith(
        req.adminUser,
        'old',
        'new',
        '127.0.0.1',
      );
      expect(res._headers['X-RateLimit-Remaining']).toBe('2');
      expect(cookie).toHaveBeenCalledWith(
        'admin_rt',
        token.access_token,
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'strict',
          maxAge: 120_000,
          path: '/admin/auth',
        }),
      );
    });
  });

  describe('login', () => {
    it('updates the HttpOnly cookie only when refresh issues a new token', async () => {
      const { req, res } = makeReqRes();
      req.cookies.admin_rt = 'old-token';
      adminAuthService.refreshAdminSession.mockResolvedValueOnce({
        access_token: 'old-token',
        token_type: 'Bearer',
        expires_in: 2_000,
      });
      await controller.refresh(req, res);
      expect(res._cookies.admin_rt).toBeUndefined();

      adminAuthService.refreshAdminSession.mockResolvedValueOnce({
        access_token: 'new-token',
        token_type: 'Bearer',
        expires_in: 1_000,
      });
      const setCookie = jest.spyOn(res, 'cookie');
      await controller.refresh(req, res);
      expect(setCookie).toHaveBeenCalledWith(
        'admin_rt',
        'new-token',
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'strict',
          maxAge: 1_000_000,
          path: '/admin/auth',
        }),
      );
    });

    it('should call adminAuthService.login with username, password, and extracted IP', async () => {
      const serviceResponse = {
        access_token: 'jwt-token',
        token_type: 'Bearer',
        expires_in: 3600,
        rateLimitHeaders: {
          'X-RateLimit-Limit': '5',
          'X-RateLimit-Remaining': '4',
          'X-RateLimit-Reset': '1700000060',
        },
      };
      adminAuthService.login.mockResolvedValue(serviceResponse);
      const { req, res } = makeReqRes({ ip: '10.0.0.1' });

      const result = await controller.login(
        { username: 'admin', password: 'password' },
        req,
        res,
      );

      expect(adminAuthService.login).toHaveBeenCalledWith(
        'admin',
        'password',
        '10.0.0.1',
      );
      // rateLimitHeaders must be forwarded to the response but NOT returned in body
      expect(result).toEqual({
        access_token: 'jwt-token',
        token_type: 'Bearer',
        expires_in: 3600,
      });
      expect(res._headers['X-RateLimit-Limit']).toBe('5');
      expect(res._headers['X-RateLimit-Remaining']).toBe('4');
    });

    it('should ignore X-Forwarded-For and use socket address when TRUSTED_PROXIES is not set', async () => {
      // Default behaviour: no trusted proxies configured.
      // X-Forwarded-For must be ignored to prevent IP spoofing.
      adminAuthService.login.mockResolvedValue({
        access_token: 'tok',
        token_type: 'Bearer',
        expires_in: 3600,
        rateLimitHeaders: {},
      });
      const { req, res } = makeReqRes({
        ip: '10.0.0.1',
        forwardedFor: '203.0.113.5, 10.0.0.1',
      });

      await controller.login({ username: 'admin', password: 'pass' }, req, res);

      // Must use the socket address, not the spoofable header value
      expect(adminAuthService.login).toHaveBeenCalledWith(
        'admin',
        'pass',
        '10.0.0.1',
      );
    });

    it('should use X-Forwarded-For when the peer is a TRUSTED_PROXIES entry', async () => {
      process.env['TRUSTED_PROXIES'] = '10.0.0.1';
      resetTrustedProxyConfig();

      adminAuthService.login.mockResolvedValue({
        access_token: 'tok',
        token_type: 'Bearer',
        expires_in: 3600,
        rateLimitHeaders: {},
      });
      const { req, res } = makeReqRes({
        ip: '10.0.0.1',
        forwardedFor: '203.0.113.5, 10.0.0.1',
      });

      await controller.login({ username: 'admin', password: 'pass' }, req, res);

      // Peer is trusted — use first value from X-Forwarded-For
      expect(adminAuthService.login).toHaveBeenCalledWith(
        'admin',
        'pass',
        '203.0.113.5',
      );
    });

    it('should propagate rate-limit errors from service', async () => {
      adminAuthService.login.mockRejectedValue(
        new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS),
      );
      const { req, res } = makeReqRes();

      await expect(
        controller.login({ username: 'admin', password: 'pass' }, req, res),
      ).rejects.toThrow(HttpException);
    });

    it('should propagate UnauthorizedException from service', async () => {
      adminAuthService.login.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      const { req, res } = makeReqRes();

      await expect(
        controller.login({ username: 'admin', password: 'wrong' }, req, res),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('getDemoInfo', () => {
    it('returns { demo: false } when DEMO_MODE is not enabled', () => {
      configService.get.mockReturnValue(undefined);
      expect(controller.getDemoInfo()).toEqual({ demo: false });
    });

    it('returns the demo credentials when DEMO_MODE=true', () => {
      configService.get.mockImplementation((key: string, def?: string) => {
        const values: Record<string, string> = {
          DEMO_MODE: 'true',
          ADMIN_USER: 'demo',
          ADMIN_PASSWORD: 'idenplane-demo',
        };
        return values[key] ?? def;
      });
      expect(controller.getDemoInfo()).toEqual({
        demo: true,
        username: 'demo',
        password: 'idenplane-demo',
      });
    });
  });

  describe('getDemoInfo without ADMIN_PASSWORD', () => {
    it('never falls back to a default password', () => {
      configService.get.mockImplementation((key: string, def?: string) =>
        key === 'DEMO_MODE' ? 'true' : def,
      );
      const info = controller.getDemoInfo();
      expect(info).toEqual({ demo: true, username: 'admin' });
      expect(info).not.toHaveProperty('password');
    });
  });

  describe('getMe', () => {
    const principal = (roles: string[], realmIds: string[] = []) => ({
      kind: 'user',
      userId: 'user-1',
      username: 'sample-admin',
      roles,
      realmIds: new Set(realmIds),
    });

    it('describes a super-admin from the resolved principal', async () => {
      const req = { adminPrincipal: principal(['super-admin']) } as any;
      expect(await controller.getMe(req)).toEqual({
        userId: 'user-1',
        username: 'sample-admin',
        kind: 'user',
        roles: ['super-admin'],
        superAdmin: true,
        readAllRealms: true,
        writeAllRealms: true,
        managedRealms: [],
        mfa: {
          enrolled: false,
          required: true,
          verified: false,
          amr: [],
          authTime: null,
        },
      });
    });

    it('says whether the session proved a second factor', async () => {
      const req = {
        adminPrincipal: { ...principal(['super-admin']), mfaEnrolled: true },
        adminUser: {
          userId: 'user-1',
          roles: [],
          acr: 'urn:idenplane:acr:webauthn',
          amr: ['pwd', 'hwk', 'mfa'],
          authTime: 1700000000,
        },
      } as any;
      expect((await controller.getMe(req)).mfa).toEqual({
        enrolled: true,
        required: true,
        verified: true,
        amr: ['pwd', 'hwk', 'mfa'],
        authTime: 1700000000,
      });
    });

    it('has no MFA view for the API key', async () => {
      const req = {
        adminPrincipal: { ...principal(['super-admin']), kind: 'api-key' },
      } as any;
      expect((await controller.getMe(req)).mfa).toBeNull();
      expect(adminMfa.policy).not.toHaveBeenCalled();
    });

    it('lists the realms a realm-admin manages', async () => {
      principals.realmNames.mockResolvedValue(['realm-a']);
      const req = {
        adminPrincipal: principal(['realm-admin'], ['id-a']),
      } as any;
      const me = await controller.getMe(req);
      expect(me).toMatchObject({
        superAdmin: false,
        readAllRealms: false,
        writeAllRealms: false,
        managedRealms: ['realm-a'],
      });
      expect(principals.realmNames).toHaveBeenCalledWith(new Set(['id-a']));
    });

    it('reads all realms as view-only and changes none', async () => {
      const req = { adminPrincipal: principal(['view-only']) } as any;
      expect(await controller.getMe(req)).toMatchObject({
        readAllRealms: true,
        writeAllRealms: false,
        managedRealms: [],
      });
    });

    it('should throw UnauthorizedException without a resolved admin', async () => {
      const req = { adminUser: { userId: 'user-1', roles: [] } } as any;
      await expect(controller.getMe(req)).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(controller.getMe(req)).rejects.toThrow('Not authenticated');
    });
  });

  describe('getPermissions (who am I, in permissions)', () => {
    const principal = (roles: string[]) => ({
      kind: 'user',
      userId: 'user-1',
      username: 'sample-admin',
      roles,
      realmIds: new Set<string>(),
    });

    it('gives a scoped key exactly its own scope', async () => {
      principals.realmNames.mockResolvedValue(['realm-a']);
      const req = {
        adminPrincipal: {
          kind: 'api-key',
          userId: 'api-key:key-1',
          username: null,
          roles: [],
          realmIds: new Set(['id-a']),
          apiKey: {
            id: 'key-1',
            name: 'mcp',
            permissions: new Set(['users:write', 'groups:read']),
            allRealms: false,
            realmIds: new Set(['id-a']),
            allowedIps: ['203.0.113.0/24'],
            expiresAt: new Date('2027-01-01T00:00:00Z'),
          },
        },
      } as any;
      expect(await controller.getPermissions(req)).toEqual({
        kind: 'api-key',
        scoped: true,
        apiKey: {
          id: 'key-1',
          name: 'mcp',
          expiresAt: '2027-01-01T00:00:00.000Z',
          allowedIps: ['203.0.113.0/24'],
        },
        permissions: ['users:read', 'users:write', 'groups:read'],
        allRealms: false,
        realms: ['realm-a'],
      });
    });

    it('gives a super-admin (and the static key) every permission everywhere', async () => {
      const res = await controller.getPermissions({
        adminPrincipal: principal(['super-admin']),
      } as any);
      expect(res.scoped).toBe(false);
      expect(res.allRealms).toBe(true);
      expect(res.permissions).toContain('api-keys:write');
      expect(res.permissions).toContain('system:write');
    });

    it('gives view-only every read and nothing else', async () => {
      const res = await controller.getPermissions({
        adminPrincipal: principal(['view-only']),
      } as any);
      expect(res.permissions.every((p: string) => p.endsWith(':read'))).toBe(
        true,
      );
      expect(res.permissions).toContain('users:read');
      expect(res.allRealms).toBe(true);
    });

    it.each([
      ['super-admin', 'read', false, true],
      ['super-admin', 'write', true, true],
      ['realm-admin', 'write', true, false],
      ['realm-admin', 'read', false, false],
      ['view-only', 'write', false, true],
    ] as const)(
      'reports the intersection for %s with %s scope',
      async (role, scope, write, allRealms) => {
        principals.realmNames.mockResolvedValue(['realm-a']);
        const delegated = { scope, clientId: 'connector' };
        const req = {
          adminPrincipal: {
            ...principal([role]),
            realmIds: new Set(['a']),
            delegated: { ...delegated, actorClientId: 'actor' },
          },
        } as any;
        const result = await controller.getPermissions(req);
        expect(result).toEqual({
          kind: 'user',
          scoped: false,
          apiKey: null,
          delegated,
          allRealms,
          realms: allRealms ? [] : ['realm-a'],
          permissions: [
            'realms',
            'users',
            'groups',
            'roles',
            'clients',
            'sessions',
            'events',
          ].flatMap((resource) =>
            write
              ? [`${resource}:read`, `${resource}:write`]
              : [`${resource}:read`],
          ),
        });
        const me = await controller.getMe(req);
        expect(me.delegated).toEqual(delegated);
        expect(me.writeAllRealms).toBe(false);
      },
    );

    it('needs a resolved admin', async () => {
      await expect(controller.getPermissions({} as any)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });
});
