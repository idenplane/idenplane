import { HttpAdapterHost } from '@nestjs/core';
import {
  ExpressAdapter,
  type NestExpressApplication,
} from '@nestjs/platform-express';
import { ServeStaticModule } from '@nestjs/serve-static';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { LoggerModule } from 'nestjs-pino';
import { join } from 'node:path';
import request from 'supertest';
import { FlowRuntimeService } from '../src/auth-flow/flow-runtime.service';
import { CacheService } from '../src/cache/cache.service';
import { CsrfService } from '../src/common/csrf/csrf.service';
import { GlobalExceptionFilter } from '../src/common/filters/http-exception.filter';
import { registerAdminApiV1Alias } from '../src/common/http/admin-api-v1';
import { applySecurityHeaders } from '../src/common/security/http-security-headers';
import { EmailService } from '../src/email/email.service';
import { LoginController } from '../src/login/login.controller';
import { OAuthController } from '../src/oauth/oauth.controller';
import { OrganizationHomeRealmService } from '../src/organizations/organization-home-realm.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RateLimitGuard } from '../src/rate-limit/rate-limit.guard';
import { SamlIdpController } from '../src/saml/saml-idp.controller';
import { SamlSpAdminController } from '../src/saml/saml-sp-admin.controller';
import { ScimController } from '../src/scim/scim.controller';
import { ScimServiceProviderConfigService } from '../src/scim/service-provider-config.service';
import { ThemeRenderingModule } from '../src/theme/theme.module';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';

describe('Server pages (HTTP integration)', () => {
  let app: NestExpressApplication;
  const login = '/realms/demo/login';
  const browser =
    'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  // What a browser sends when a person opens an address.
  const navigation = { Accept: browser, 'Sec-Fetch-Mode': 'navigate' };

  beforeAll(async () => {
    // ServeStaticModule picks its loader at compile time, before a testing
    // module normally has an HTTP adapter.
    const adapter = new ExpressAdapter();
    // A real realm guard, login form and retry, without a database or a
    // credential check. The failed CSRF check must precede authentication.
    const module = await Test.createTestingModule({
      imports: [
        ThemeRenderingModule,
        // Its catch-all populates req.route even on a miss.
        LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
        ServeStaticModule.forRoot({
          rootPath: join(process.cwd(), 'admin-ui', 'public'),
          serveRoot: '/console',
        }),
      ],
      controllers: [
        LoginController,
        OAuthController,
        SamlIdpController,
        SamlSpAdminController,
        ScimController,
      ],
      providers: [CsrfService, ScimServiceProviderConfigService],
    })
      .overrideProvider(HttpAdapterHost)
      .useValue({ httpAdapter: adapter })
      .overrideProvider(PrismaService)
      .useValue({
        realm: { findUnique: () => null },
        identityProvider: { findMany: () => [] },
      })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .useMocker((provider) => {
        if (provider === CacheService) {
          return {
            getCachedRealmByName: (name: string) =>
              name === 'demo' || name === 'midnight'
                ? {
                    id: name,
                    name,
                    enabled: true,
                    loginTheme: name === 'midnight' ? name : 'idenplane',
                  }
                : null,
          };
        }
        if (provider === FlowRuntimeService)
          return { showLoginPage: () => false };
        if (provider === EmailService) return { isConfigured: () => true };
        if (provider === OrganizationHomeRealmService) {
          return {
            identityProviderByHint: () => null,
            identityProviderFor: () => null,
            managedIdentityProviderAliases: () => [],
            isActive: () => false,
          };
        }
        return {};
      })
      .compile();
    app = module.createNestApplication<NestExpressApplication>(adapter);
    registerAdminApiV1Alias(app);
    applySecurityHeaders(app);
    app.use(cookieParser());
    app.useGlobalFilters(new GlobalExceptionFilter());
    useThemeViews(app);
    await app.init();
  });

  beforeEach(() => {
    jest.replaceProperty(process, 'env', { ...process.env });
    delete process.env.ROOT_REDIRECT_ENABLED;
    app.set('trust proxy', false);
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(() => app?.close());

  it.each(['get', 'head'] as const)(
    'redirects %s / to the console',
    async (method) => {
      await request(app.getHttpServer())
        [method]('/')
        .set(navigation)
        .expect(302)
        .expect('Location', '/console/');
    },
  );

  it('serves a localized page under the existing CSP, with an empty HEAD body', async () => {
    const server = request(app.getHttpServer());
    const page = await server
      .get('/realms/nope')
      .set(navigation)
      .set('Accept-Language', 'ar-EG, en;q=0.8')
      .expect(404)
      .expect('Content-Type', /text\/html/)
      .expect('Content-Language', 'ar')
      .expect('Vary', /Accept, Sec-Fetch-Mode, Accept-Language/)
      .expect('Content-Security-Policy', /script-src 'self';/)
      .expect('Content-Security-Policy', /style-src 'self' 'unsafe-inline'/);
    expect(page.text).toContain('lang="ar" dir="rtl"');
    expect(page.text).toContain('href="/console/"');
    const head = await server
      .head('/nope')
      .set(navigation)
      .expect(404)
      .expect('Content-Type', /text\/html/);
    expect(head.text).toBeUndefined();
  });

  it.each([
    ['get', '/nope', undefined],
    ['get', '/nope', 'application/json'],
    ['get', '/realms/nope', '*/*'],
    ['get', '/', browser],
    ['get', '/nope', browser],
    ['get', '/api/v1/admin/unknown', 'application/json'],
    ['post', '/', browser],
  ] as const)(
    'keeps the JSON envelope for %s %s with Accept %s',
    async (method, path, accept) => {
      const req = request(app.getHttpServer())[method](path);
      if (accept) req.set('Accept', accept);
      const { body } = await req
        .expect(404)
        .expect('Content-Type', /application\/json/);
      expect(body).toEqual({
        statusCode: 404,
        error: 'Not Found',
        message: 'Not Found',
        timestamp: expect.any(String),
      });
    },
  );

  it('disables the redirect and all console links together', async () => {
    process.env.ROOT_REDIRECT_ENABLED = 'false';
    const server = request(app.getHttpServer());
    for (const path of ['/', '/nope']) {
      const page = await server.get(path).set(navigation).expect(404);
      expect(page.text).toContain('Page not found');
      expect(page.text).not.toContain('/console');
    }
    await server.head('/').set(navigation).expect(404);
    await server
      .get('/')
      .expect(404)
      .expect('Content-Type', /application\/json/);
    await server.get('/console/favicon.svg').expect(200);
  });

  it.each([
    '/realms/nope/login',
    '/realms/nope/protocol/openid-connect/auth',
    '/realms/nope/protocol/saml',
    '/admin/realms/nope/saml-service-providers',
    '/api/v1/admin/realms/nope/saml-service-providers',
  ])('preserves the realm guard error on %s', async (path) => {
    const realm = await request(app.getHttpServer())
      .get(path)
      .set(navigation)
      .expect(404)
      .expect('Content-Type', /application\/json/);
    expect(realm.body).toEqual({
      statusCode: 404,
      error: 'Not Found',
      message: "Realm 'nope' not found",
      timestamp: expect.any(String),
    });
  });

  it('leaves a SCIM error to the SCIM filter', async () => {
    const scim = await request(app.getHttpServer())
      .get('/scim/v2/Schemas/nope')
      .set(navigation)
      .expect(404)
      .expect('Content-Type', /application\/scim\+json/);
    expect(scim.body).toEqual({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: '404',
      detail: "Schema 'nope' not found",
    });
  });

  async function submitWithoutCookie(path: string, proto: string) {
    const server = request(app.getHttpServer());
    const form = await server
      .get(path)
      .set('X-Forwarded-Proto', proto)
      .expect(200);
    expect(form.headers['set-cookie']).toEqual(
      expect.arrayContaining([expect.stringMatching(/^XSRF-TOKEN-.*; Secure/)]),
    );
    const retry = await server
      .post(path)
      .set('X-Forwarded-Proto', proto)
      .type('form')
      .send({
        username: 'test',
        password: 'unused',
        _csrf: csrfFrom(form.text),
      })
      .expect(303);
    return retry.headers.location as string;
  }

  it('explains the missing cookie over HTTP and ignores an untrusted forwarded protocol', async () => {
    const location = await submitWithoutCookie(login, 'https');
    const server = request(app.getHttpServer());
    const page = await server
      .get(location)
      .set('X-Forwarded-Proto', 'https')
      .expect(200);
    expect(page.text).toContain('This page has expired. Please try again.');
    expect(page.text).toContain('Safari');
    expect(page.text).toContain('Use HTTPS');
    const restored = await server
      .get(location)
      .set('Cookie', `XSRF-TOKEN-demo=${csrfFrom(page.text)}`)
      .expect(200);
    expect(restored.text).not.toContain('Safari');
    app.set('trust proxy', 'loopback');
    const secure = await server
      .get(location)
      .set('X-Forwarded-Proto', 'https')
      .expect(200);
    expect(secure.text).not.toContain('Safari');
  });

  it('translates the HTTP hint in the midnight theme', async () => {
    const location = await submitWithoutCookie(
      '/realms/midnight/login',
      'http',
    );
    const page = await request(app.getHttpServer())
      .get(location)
      .set('Accept-Language', 'ar')
      .expect(200);
    expect(page.text).toContain('انتهت صلاحية هذه الصفحة.');
    expect(page.text).toContain('استخدم HTTPS');
  });

  it('omits the HTTP hint when a stale form clears a present cookie', async () => {
    const client = new Browser(app);
    await client.get(login);
    expect(client.jar.has('XSRF-TOKEN-demo')).toBe(true);
    const retry = await client.post(login, {
      username: 'test',
      password: 'unused',
      _csrf: 'expired',
    });
    expect(retry.status).toBe(303);
    expect(client.jar.has('XSRF-TOKEN-demo')).toBe(false);
    const page = await client.get(retry.headers.location as string);
    expect(page.text).toContain('This page has expired. Please try again.');
    expect(page.text).not.toContain('Safari');
  });

  it('keeps the ordinary expiry message behind a trusted HTTPS proxy', async () => {
    app.set('trust proxy', 'loopback');
    const location = await submitWithoutCookie(login, 'https');
    expect(location).not.toContain('missing_cookie');
    const page = await request(app.getHttpServer())
      .get(location)
      .set('X-Forwarded-Proto', 'https')
      .expect(200);
    expect(page.text).toContain('This page has expired. Please try again.');
    expect(page.text).not.toContain('Safari');
  });
});
