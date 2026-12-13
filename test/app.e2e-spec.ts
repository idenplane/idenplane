import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import express from 'express';
import { warnOnUntrustedForwardedFor } from '../src/common/http/deployment-warnings';
import type { App } from 'supertest/types';
import { createTestApp, type TestContext } from './setup';

describe('App bootstrap (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
  });

  afterAll(async () => {
    await ctx.cleanup();
  });

  it('should start the application without errors', () => {
    expect(app).toBeDefined();
  });

  it('GET /api-json — should return Swagger/OpenAPI JSON document', async () => {
    const res = await request(app.getHttpServer())
      .get('/api-json')
      .expect(200);

    expect(res.body).toHaveProperty('openapi');
    expect(res.body).toHaveProperty('info');
    expect(res.body.info).toHaveProperty('title', 'Idenplane');
    expect(res.body).toHaveProperty('paths');
  });
});

describe('Forwarded client address warning (e2e)', () => {
  it('warns once for forwarded requests while keeping proxy trust off', async () => {
    const warn = jest.fn();
    const app = express();
    app.use(warnOnUntrustedForwardedFor({ warn }));
    app.get('/ip', (req, res) => res.send(req.ip));

    const direct = await request(app).get('/ip').expect(200);
    expect(warn).not.toHaveBeenCalled();
    for (const forwardedFor of ['192.0.2.1', '192.0.2.2']) {
      await request(app)
        .get('/ip')
        .set('X-Forwarded-For', forwardedFor)
        .expect(200, direct.text);
    }
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
