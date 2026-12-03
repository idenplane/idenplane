import { http, HttpResponse } from 'msw';
import {
  makeRealm,
  makeUser,
  makeClient,
  makeLoginEvent,
  makeAdminEvent,
  makeStats,
  makeFailedLoginHeatmap,
  makeAuthFlow,
  makeFlowBindings,
  makeUpgradeAuditEntry,
  makePreUpgradeValidationResult,
  makeUpgradeHealthResult,
  makeRollbackCapability,
  makeNhiIdentity,
  makeConsentCategory,
  makeProxyApplication,
  makeProxyApplicationView,
  makeInitialAccessToken,
} from './data';

const BASE = '/admin';

export const handlers = [
  // Auth
  http.post(`${BASE}/auth/login`, async ({ request }) => {
    const body = (await request.json()) as {
      username?: string;
      password?: string;
    };
    if (body.username === 'admin' && body.password === 'password') {
      return HttpResponse.json({ access_token: 'mock-token-abc123' });
    }
    return HttpResponse.json(
      { message: 'Invalid credentials' },
      { status: 401 },
    );
  }),

  http.post(`${BASE}/auth/logout`, () => {
    return HttpResponse.json({ message: 'Logged out' });
  }),

  // Demo-mode hint — default to "not a demo" so the login page behaves
  // normally; demo-specific tests can override this with server.use(...).
  http.get(`${BASE}/auth/demo-info`, () => {
    return HttpResponse.json({ demo: false });
  }),

  // Who am I — a super-admin by default; permission tests override it.
  http.get(`${BASE}/auth/me`, () => {
    return HttpResponse.json({
      userId: 'admin-1',
      username: 'admin',
      kind: 'user',
      roles: ['super-admin'],
      superAdmin: true,
      readAllRealms: true,
      writeAllRealms: true,
      managedRealms: [],
      mfa: {
        enrolled: false,
        required: false,
        verified: false,
        amr: ['pwd'],
        authTime: null,
      },
    });
  }),

  // Admin accounts and realm-admin assignments
  http.get(`${BASE}/admin-accounts`, () => {
    return HttpResponse.json([
      {
        id: 'admin-1',
        username: 'admin',
        email: null,
        enabled: true,
        roles: ['super-admin'],
        realms: [],
        mfa: {
          enrolled: true,
          totp: true,
          passkeys: 1,
          recoveryCodes: 10,
          oldFormatRecoveryCodes: false,
        },
      },
      {
        id: 'ra-1',
        username: 'ops-sample',
        email: 'ops@example.com',
        enabled: true,
        roles: ['realm-admin'],
        realms: [],
        mfa: {
          enrolled: false,
          totp: false,
          passkeys: 0,
          recoveryCodes: 0,
          oldFormatRecoveryCodes: false,
        },
      },
    ]);
  }),

  // Scoped admin API keys
  http.get(`${BASE}/api-keys`, () =>
    HttpResponse.json([
      {
        id: 'key-1',
        name: 'mcp-reader',
        description: 'Support assistant',
        keyPrefix: 'iak_0a1b2c3d4e5f_',
        permissions: ['users:read', 'groups:read'],
        allRealms: false,
        realms: ['test-realm'],
        allowedIps: ['203.0.113.0/24'],
        expiresAt: null,
        lastUsedAt: '2026-11-30T10:00:00.000Z',
        createdAt: '2026-11-01T10:00:00.000Z',
        createdBy: 'admin-1',
        revokedAt: null,
        rotatedAt: null,
        previousKeyValidUntil: null,
        status: 'active',
      },
      {
        id: 'key-2',
        name: 'old-ci',
        description: null,
        keyPrefix: 'iak_ffeeddccbbaa_',
        permissions: ['clients:write'],
        allRealms: true,
        realms: [],
        allowedIps: [],
        expiresAt: null,
        lastUsedAt: null,
        createdAt: '2026-10-01T10:00:00.000Z',
        createdBy: 'api-key:admin',
        revokedAt: '2026-10-02T10:00:00.000Z',
        rotatedAt: null,
        previousKeyValidUntil: null,
        status: 'revoked',
      },
    ]),
  ),

  // Admin console MFA
  http.get(`${BASE}/admin-mfa/policy`, () =>
    HttpResponse.json({ required: false, source: 'setting' }),
  ),
  http.get(`${BASE}/auth/mfa`, () =>
    HttpResponse.json({
      policy: { required: false, source: 'setting' },
      enrolled: false,
      totp: false,
      passkeys: [],
      recoveryCodes: { remaining: 0, oldFormat: false },
      session: { verified: false, authTime: null },
    }),
  ),

  http.put(`${BASE}/admin-accounts/:userId/realms`, async ({ request }) => {
    const body = (await request.json()) as { realms: string[] };
    return HttpResponse.json({ realms: body.realms });
  }),

  // Realms
  http.get(`${BASE}/realms`, () => {
    return HttpResponse.json([
      makeRealm({ id: 'realm-1', name: 'master', displayName: 'Master' }),
      makeRealm({
        id: 'realm-2',
        name: 'test-realm',
        displayName: 'Test Realm',
      }),
    ]);
  }),

  http.get(`${BASE}/realms/:name`, ({ params }) => {
    return HttpResponse.json(
      makeRealm({
        name: params.name as string,
        displayName: String(params.name),
      }),
    );
  }),

  http.post(`${BASE}/realms`, async ({ request }) => {
    const body = (await request.json()) as Partial<
      ReturnType<typeof makeRealm>
    >;
    return HttpResponse.json(makeRealm({ ...body }), { status: 201 });
  }),

  http.put(`${BASE}/realms/:name`, async ({ params, request }) => {
    const body = (await request.json()) as Partial<
      ReturnType<typeof makeRealm>
    >;
    return HttpResponse.json(
      makeRealm({ name: params.name as string, ...body }),
    );
  }),

  http.delete(`${BASE}/realms/:name`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // Users
  http.get(`${BASE}/realms/:name/users`, ({ request }) => {
    const url = new URL(request.url);
    const page = Number(url.searchParams.get('page') ?? 1);
    const limit = Number(url.searchParams.get('limit') ?? 20);
    const users = [
      makeUser({ id: 'user-1', username: 'alice', email: 'alice@example.com' }),
      makeUser({
        id: 'user-2',
        username: 'bob',
        email: 'bob@example.com',
        enabled: false,
      }),
    ];
    const sliced = users.slice((page - 1) * limit, page * limit);
    return HttpResponse.json({ users: sliced, total: users.length });
  }),

  http.get(`${BASE}/realms/:name/users/:id/role-mappings/effective`, () => {
    return HttpResponse.json({ realmRoles: [], clientRoles: {} });
  }),

  http.get(`${BASE}/realms/:name/users/:id`, ({ params }) => {
    return HttpResponse.json(makeUser({ id: params.id as string }));
  }),

  http.post(`${BASE}/realms/:name/users`, async ({ request }) => {
    const body = (await request.json()) as Partial<ReturnType<typeof makeUser>>;
    return HttpResponse.json(makeUser({ ...body, id: 'new-user-1' }), {
      status: 201,
    });
  }),

  http.put(`${BASE}/realms/:name/users/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Partial<ReturnType<typeof makeUser>>;
    return HttpResponse.json(makeUser({ id: params.id as string, ...body }));
  }),

  http.delete(`${BASE}/realms/:name/users/:id`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // Clients
  http.get(`${BASE}/realms/:name/clients`, () => {
    return HttpResponse.json([
      makeClient({
        id: 'client-1',
        clientId: 'my-app',
        clientType: 'CONFIDENTIAL',
      }),
      makeClient({
        id: 'client-2',
        clientId: 'public-app',
        clientType: 'PUBLIC',
        name: 'Public App',
      }),
    ]);
  }),

  http.get(`${BASE}/realms/:name/clients/:id`, ({ params }) => {
    return HttpResponse.json(makeClient({ clientId: params.id as string }));
  }),

  http.post(`${BASE}/realms/:name/clients`, async ({ request }) => {
    const body = (await request.json()) as Partial<
      ReturnType<typeof makeClient>
    >;
    return HttpResponse.json(
      makeClient({
        ...body,
        id: 'new-client-1',
        clientSecret: 'super-secret-value',
      }),
      { status: 201 },
    );
  }),

  http.put(`${BASE}/realms/:name/clients/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Partial<
      ReturnType<typeof makeClient>
    >;
    return HttpResponse.json(makeClient({ id: params.id as string, ...body }));
  }),

  http.delete(`${BASE}/realms/:name/clients/:id`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // Initial access tokens (dynamic client registration)
  http.get(`${BASE}/realms/:name/clients-initial-access`, () => {
    return HttpResponse.json([makeInitialAccessToken()]);
  }),

  http.post(
    `${BASE}/realms/:name/clients-initial-access`,
    async ({ request }) => {
      const body = (await request.json()) as {
        expiration?: number;
        count?: number;
      };
      return HttpResponse.json(
        {
          ...makeInitialAccessToken({
            id: 'iat-new',
            count: body.count ?? 1,
            remainingCount: body.count ?? 1,
            expiration: body.expiration ?? 86400,
          }),
          token: 'iat-token-value',
        },
        { status: 201 },
      );
    },
  ),

  http.delete(`${BASE}/realms/:name/clients-initial-access/:id`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // Proxy applications (forward-auth)
  http.get(`${BASE}/realms/:name/proxy-applications`, () => {
    return HttpResponse.json([
      makeProxyApplicationView(),
      makeProxyApplicationView({
        application: makeProxyApplication({
          id: 'proxy-app-2',
          slug: 'wiki',
          name: 'Wiki',
          enabled: false,
        }),
        callbackRegistered: false,
      }),
    ]);
  }),

  http.get(`${BASE}/realms/:name/proxy-applications/:slug`, ({ params }) => {
    return HttpResponse.json(
      makeProxyApplicationView({
        application: makeProxyApplication({ slug: params.slug as string }),
      }),
    );
  }),

  http.post(`${BASE}/realms/:name/proxy-applications`, async ({ request }) => {
    const body = (await request.json()) as Partial<
      ReturnType<typeof makeProxyApplication>
    >;
    return HttpResponse.json(
      makeProxyApplicationView({
        application: makeProxyApplication({ ...body, id: 'new-proxy-app-1' }),
        callbackRegistered: false,
      }),
      { status: 201 },
    );
  }),

  http.put(
    `${BASE}/realms/:name/proxy-applications/:slug`,
    async ({ params, request }) => {
      const body = (await request.json()) as Partial<
        ReturnType<typeof makeProxyApplication>
      >;
      return HttpResponse.json(
        makeProxyApplicationView({
          application: makeProxyApplication({
            slug: params.slug as string,
            ...body,
          }),
        }),
      );
    },
  ),

  http.delete(`${BASE}/realms/:name/proxy-applications/:slug`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(
    `${BASE}/realms/:name/proxy-applications/:slug/revoke-sessions`,
    () => {
      return HttpResponse.json({ revoked: 2 });
    },
  ),

  // Non-Human Identities
  http.get(`${BASE}/realms/:name/nhi`, () => {
    return HttpResponse.json([
      makeNhiIdentity({
        id: 'nhi-1',
        name: 'sensor-gateway-01',
        identityType: 'IOT_DEVICE',
        lifecycleStatus: 'ACTIVE',
        enabled: true,
        certificateFingerprint:
          'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
      }),
      makeNhiIdentity({
        id: 'nhi-2',
        name: 'ai-assistant-01',
        identityType: 'AI_AGENT',
        lifecycleStatus: 'PROVISIONING',
        enabled: true,
        certificateFingerprint:
          '11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00',
      }),
    ]);
  }),

  // An NHI identity's OAuth client (RFC 8705 NHI binding): none by default.
  http.get(`${BASE}/realms/:name/nhi/:id/oauth-client`, () => {
    return HttpResponse.json(
      { statusCode: 404, message: 'The NHI identity has no OAuth client' },
      { status: 404 },
    );
  }),

  http.post(`${BASE}/realms/:name/nhi/:id/oauth-client`, ({ params }) => {
    return HttpResponse.json(
      {
        id: 'client-nhi-1',
        clientId: `nhi-${String(params.id)}`,
        name: 'sensor-gateway-01',
        enabled: true,
        clientType: 'CONFIDENTIAL',
        grantTypes: ['client_credentials'],
        tokenEndpointAuthMethod: 'self_signed_tls_client_auth',
        tlsClientCertificateBoundAccessTokens: true,
        nhiIdentityId: String(params.id),
        tokenEndpoint: `/realms/${String(params.name)}/protocol/openid-connect/token`,
        mtlsClientAuthEnabled: true,
        createdAt: '2026-11-13T00:00:00.000Z',
      },
      { status: 201 },
    );
  }),

  // Stats
  http.get(`${BASE}/realms/:name/stats`, () => {
    return HttpResponse.json(makeStats());
  }),

  http.get(`${BASE}/realms/:name/stats/failed-login-heatmap`, () => {
    return HttpResponse.json(makeFailedLoginHeatmap());
  }),

  http.get(`${BASE}/realms/:name/brute-force/blocked-ips`, () => {
    return HttpResponse.json([]);
  }),

  http.get(`${BASE}/realms/:name/brute-force/locked-users`, () => {
    return HttpResponse.json([]);
  }),

  // Migration
  http.post(`${BASE}/migration/:source`, async ({ request, params }) => {
    const body = (await request.json()) as { dryRun?: boolean };
    return HttpResponse.json({
      source: params.source,
      dryRun: body.dryRun ?? false,
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:01.000Z',
      summary: {
        users: { created: 2, skipped: 0, failed: 0 },
        clients: { created: 1, skipped: 0, failed: 0 },
        roles: { created: 0, skipped: 0, failed: 0 },
      },
      errors: [],
      warnings: [],
    });
  }),

  // Events (for dashboard)
  http.get(`${BASE}/realms/:name/events`, () => {
    return HttpResponse.json([
      makeLoginEvent({ id: 'ev-1', type: 'LOGIN', userId: 'user-1' }),
      makeLoginEvent({
        id: 'ev-2',
        type: 'LOGIN_ERROR',
        userId: 'user-2',
        error: 'Invalid credentials',
      }),
    ]);
  }),

  http.get(`${BASE}/realms/:name/admin-events/verify`, () => {
    return HttpResponse.json({
      ok: true,
      checked: 1,
      pending: 0,
      anchor: { seq: 0, hash: '0'.repeat(64) },
      head: { seq: 1, hash: 'a'.repeat(64) },
      firstBreak: null,
      verifiedAt: '2026-12-01T10:00:00.000Z',
    });
  }),

  http.get(`${BASE}/realms/:name/keys/rotation`, () => {
    return HttpResponse.json({
      rotationDays: 90,
      prePublishHours: 24,
      retainDays: 0,
      effectiveRetainDays: 31,
      nextPublishAt: '2027-02-25T10:00:00.000Z',
      nextActivationAt: '2027-02-26T10:00:00.000Z',
      retiresAt: {},
    });
  }),

  http.get(`${BASE}/realms/:name/admin-events`, () => {
    return HttpResponse.json([
      makeAdminEvent({
        id: 'adm-1',
        operationType: 'CREATE',
        resourceType: 'USER',
        resourcePath: '/users/user-1',
      }),
    ]);
  }),

  // Auth Flows
  http.get(`${BASE}/realms/:name/auth-flows`, () => {
    return HttpResponse.json([
      makeAuthFlow({ id: 'flow-1', name: 'Basic Login', isDefault: true }),
      makeAuthFlow({ id: 'flow-2', name: 'MFA Required', isDefault: false }),
    ]);
  }),

  // Declared before `auth-flows/:id` so "bindings" is not taken as an id.
  http.get(`${BASE}/realms/:name/auth-flows/bindings`, () => {
    return HttpResponse.json(makeFlowBindings());
  }),

  http.put(`${BASE}/realms/:name/auth-flows/bindings`, async ({ request }) => {
    const body = (await request.json()) as {
      browserFlowId?: string | null;
      authFlowsEnabled?: boolean;
      clients?: Array<{ clientId: string; authFlowId: string | null }>;
    };
    const current = makeFlowBindings();
    return HttpResponse.json({
      ...current,
      ...(body.browserFlowId !== undefined && {
        browserFlowId: body.browserFlowId,
      }),
      ...(body.authFlowsEnabled !== undefined && {
        authFlowsEnabled: body.authFlowsEnabled,
      }),
      clients: current.clients.map((c) => {
        const patch = body.clients?.find((p) => p.clientId === c.clientId);
        return patch ? { ...c, authFlowId: patch.authFlowId } : c;
      }),
    });
  }),

  http.post(`${BASE}/realms/:name/auth-flows/:id/validate`, () => {
    return HttpResponse.json({ valid: true, errors: [] });
  }),

  http.get(`${BASE}/realms/:name/auth-flows/:id`, ({ params }) => {
    return HttpResponse.json(makeAuthFlow({ id: params.id as string }));
  }),

  http.post(`${BASE}/realms/:name/auth-flows`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(makeAuthFlow({ ...body, id: 'new-flow-1' }), {
      status: 201,
    });
  }),

  http.put(
    `${BASE}/realms/:name/auth-flows/:id`,
    async ({ params, request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(
        makeAuthFlow({ id: params.id as string, ...body }),
      );
    },
  ),

  http.delete(`${BASE}/realms/:name/auth-flows/:id`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // Health
  http.get('/health/ready', () => {
    return HttpResponse.json({
      status: 'ok',
      info: { database: { status: 'up' }, memory_heap: { status: 'up' } },
    });
  }),

  // Upgrade endpoints
  http.get(`${BASE}/upgrade/status`, () => {
    return HttpResponse.json(
      makeUpgradeAuditEntry({
        status: 'COMPLETED',
        fromVersion: '1.0.0',
        toVersion: '1.1.0',
      }),
    );
  }),

  http.get(`${BASE}/upgrade/history`, ({ request }) => {
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get('limit') ?? 10);
    const entries = [
      makeUpgradeAuditEntry({ id: 'upgrade-1', status: 'COMPLETED' }),
      makeUpgradeAuditEntry({
        id: 'upgrade-2',
        status: 'COMPLETED',
        fromVersion: '0.9.0',
        toVersion: '1.0.0',
      }),
      makeUpgradeAuditEntry({
        id: 'upgrade-3',
        status: 'FAILED',
        toVersion: '1.2.0',
        errorMessage: 'Database migration failed',
      }),
    ];
    return HttpResponse.json(entries.slice(0, limit));
  }),

  http.get(`${BASE}/upgrade/pre-validation`, () => {
    return HttpResponse.json(makePreUpgradeValidationResult());
  }),

  http.get(`${BASE}/upgrade/health`, () => {
    return HttpResponse.json(makeUpgradeHealthResult());
  }),

  http.get(`${BASE}/upgrade/rollback/capability`, () => {
    return HttpResponse.json(makeRollbackCapability());
  }),

  // /upgrade/audit is what MigrationHistoryPage uses: unlike /history it
  // honours ?limit server-side. Clamped to 100 here to mirror the server, so
  // the mock cannot be more permissive than production — that mismatch is
  // exactly what hid the broken pagination.
  http.get(`${BASE}/upgrade/audit`, ({ request }) => {
    const url = new URL(request.url);
    const raw = Number(url.searchParams.get('limit') ?? 20);
    const limit = Math.min(Math.max(Number.isNaN(raw) ? 20 : raw, 1), 100);
    const entries = [
      makeUpgradeAuditEntry({ id: 'upgrade-1', status: 'COMPLETED' }),
      makeUpgradeAuditEntry({
        id: 'upgrade-2',
        status: 'COMPLETED',
        fromVersion: '0.9.0',
        toVersion: '1.0.0',
      }),
      makeUpgradeAuditEntry({
        id: 'upgrade-3',
        status: 'FAILED',
        toVersion: '1.2.0',
        errorMessage: 'Database migration failed',
      }),
    ].slice(0, limit);
    return HttpResponse.json({ entries, total: entries.length });
  }),

  http.get(`${BASE}/upgrade/config-compatibility`, () => {
    return HttpResponse.json({
      compatible: true,
      version: '1.2.0',
      issues: [],
      summary: { errors: 0, warnings: 0 },
    });
  }),

  http.post(`${BASE}/upgrade`, async ({ request }) => {
    const body = (await request.json()) as {
      toVersion: string;
      dryRun?: boolean;
    };
    return HttpResponse.json({
      success: true,
      upgradeId: 'upg-mock',
      fromVersion: '1.1.0',
      toVersion: body.toVersion,
      stages: [
        {
          stage: 'INITIALIZATION',
          success: true,
          message: 'Initialized',
          duration: 10,
        },
        {
          stage: 'PRE_VALIDATION',
          success: true,
          message: 'Checks passed',
          duration: 20,
        },
      ],
      rollbackTriggered: false,
      duration: 30,
    });
  }),

  // Previously absent, so UpgradeStatusPage's rollback mutation fired at
  // nothing and that path was never exercised.
  http.post(`${BASE}/upgrade/rollback`, () => {
    return HttpResponse.json({
      success: true,
      rollbackVersion: '1.0.0',
      previousVersion: '1.1.0',
      backupRestored: true,
      duration: 1200,
      timestamp: new Date().toISOString(),
    });
  }),

  http.get(`${BASE}/system/version`, () => {
    return HttpResponse.json({
      version: '1.1.0',
      schemaVersion: '20260101000000_init',
      pendingMigrations: [],
      databaseUpToDate: true,
    });
  }),

  // Theme versions
  http.get(`${BASE}/realms/:name/themes/:themeId/versions`, () => {
    return HttpResponse.json([
      {
        id: 'v2',
        themeId: 'test-theme-id',
        version: 2,
        changes: 'Second version',
        checksum: 'abc123',
        styles: {},
        components: [],
        assets: {},
        settings: {},
        createdAt: new Date().toISOString(),
        createdBy: 'admin',
      },
      {
        id: 'v1',
        themeId: 'test-theme-id',
        version: 1,
        changes: 'Initial version',
        checksum: 'def456',
        styles: {},
        components: [],
        assets: {},
        settings: {},
        createdAt: new Date(Date.now() - 3600000).toISOString(),
        createdBy: 'admin',
      },
    ]);
  }),

  // Consent categories
  http.get(`${BASE}/realms/:name/consent-categories`, () => {
    return HttpResponse.json([
      makeConsentCategory({
        id: 'cat-1',
        key: 'marketing',
        displayName: 'Marketing',
      }),
      makeConsentCategory({
        id: 'cat-2',
        key: 'analytics',
        displayName: 'Analytics',
        required: true,
      }),
    ]);
  }),

  http.get(
    `${BASE}/realms/:name/consent-categories/:id/stats`,
    ({ params }) => {
      return HttpResponse.json({
        categoryId: params.id,
        categoryKey: 'marketing',
        categoryName: 'Marketing',
        totalGrants: 120,
        totalRevokes: 8,
        grants24h: 5,
        grants7d: 30,
        grants30d: 95,
        activeUsers24h: 4,
        activeUsers7d: 22,
        activeUsers30d: 70,
      });
    },
  ),

  http.get(`${BASE}/realms/:name/consent-categories/:id`, ({ params }) => {
    return HttpResponse.json(makeConsentCategory({ id: params.id as string }));
  }),

  http.post(`${BASE}/realms/:name/consent-categories`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(makeConsentCategory({ id: 'cat-new', ...body }), {
      status: 201,
    });
  }),

  http.put(
    `${BASE}/realms/:name/consent-categories/:id`,
    async ({ params, request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(
        makeConsentCategory({ id: params.id as string, ...body }),
      );
    },
  ),

  http.delete(`${BASE}/realms/:name/consent-categories/:id`, () => {
    return new HttpResponse(null, { status: 204 });
  }),

  // User consents (per-client scope grants) + history
  http.get(`${BASE}/realms/:name/users/:id/consents`, () => {
    return HttpResponse.json([
      {
        id: 'uc-1',
        clientId: 'client-1',
        clientName: 'Test Client',
        scopes: ['openid', 'profile'],
        createdAt: '2026-05-20T10:00:00.000Z',
        updatedAt: '2026-05-20T10:00:00.000Z',
      },
    ]);
  }),

  http.get(`${BASE}/realms/:name/users/:id/consents/history`, ({ request }) => {
    const url = new URL(request.url);
    const page = Number(url.searchParams.get('page') ?? 1);
    const limit = Number(url.searchParams.get('limit') ?? 20);
    return HttpResponse.json({
      history: [
        {
          id: 'uch-1',
          clientId: 'client-1',
          clientName: 'Test Client',
          action: 'granted',
          scopes: ['openid', 'profile'],
          policyVersion: null,
          ipAddress: '127.0.0.1',
          userAgent: 'test',
          metadata: null,
          createdAt: '2026-05-20T10:00:00.000Z',
        },
      ],
      total: 1,
      page,
      pageSize: limit,
    });
  }),

  // Consent statistics (realm)
  http.get(`${BASE}/realms/:name/stats/consents`, () => {
    return HttpResponse.json({
      totalConsents: 42,
      activeUsersWithConsents24h: 5,
      activeUsersWithConsents7d: 12,
      activeUsersWithConsents30d: 30,
      consentActionsLast24h: 8,
      consentActionsLast7d: 25,
      consentActionsLast30d: 60,
      consentsGranted24h: 6,
      consentsRevoked24h: 1,
      consentsUpdated24h: 1,
      consentsByCategory: [
        {
          categoryId: 'cat-1',
          categoryKey: 'marketing',
          categoryName: 'Marketing',
          required: false,
          totalGrants: 120,
          distinctUsers: 70,
        },
      ],
      pendingDeletions: 3,
      pendingDeletionsGracePeriod: 1,
    });
  }),
];
