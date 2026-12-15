import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { applySecurityHeaders } from '../security/http-security-headers.js';
import { serveBrandIcons } from './admin-ui-assets.js';

describe('public brand icons', () => {
  @Controller()
  class ProtectedRoutes {
    @Get('{*path}')
    get() {
      return 'protected';
    }
  }

  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProtectedRoutes],
    }).compile();
    app = moduleRef.createNestApplication();
    applySecurityHeaders(app);
    app.use(serveBrandIcons);
    app.useGlobalGuards({ canActivate: () => false });
    await app.init();
  });

  afterAll(() => app.close());

  it.each([
    ['/favicon.ico', 'image/vnd.microsoft.icon'],
    ['/favicon.svg', 'image/svg+xml'],
    ['/favicon-32x32.png', 'image/png'],
    ['/apple-touch-icon.png', 'image/png'],
  ])('serves %s without credentials', async (path, mimeType) => {
    await request(app.getHttpServer())
      .get(path)
      .expect(200)
      .expect('Content-Type', mimeType)
      .expect('Cache-Control', 'public, max-age=86400')
      .expect('Cross-Origin-Resource-Policy', 'cross-origin');
  });

  it.each([
    '/favicon-16x16.png',
    '/favicon.ico/',
    '/console/favicon.svg',
    '/realms/demo/favicon.svg',
  ])('leaves %s to the normal router', async (path) => {
    await request(app.getHttpServer()).get(path).expect(403);
  });
});
