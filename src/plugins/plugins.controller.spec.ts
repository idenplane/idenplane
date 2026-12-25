import {
  type INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Response } from 'express';
import request from 'supertest';
import type { AdminPrincipalService } from '../admin-rbac/admin-principal.service.js';
import {
  AdminAuthorizationGuard,
  type AuthorizedAdminRequest,
} from '../common/guards/admin-authorization.guard.js';
import { RequestInputPipe } from '../common/pipes/request-input.pipe.js';
import { EventsService } from '../events/events.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PluginManagerService } from './plugin-manager.service.js';
import { PluginsController } from './plugins.controller.js';

describe('Plugin configuration API', () => {
  const path = '/admin/plugins/example/config';
  const getPlugin = jest.fn();
  const replaceConfig = jest.fn();
  const recordAdminEvent = jest.fn();
  const load = jest.fn();
  const master = jest.fn().mockResolvedValue({ id: 'master-id' });
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PluginsController],
      providers: [
        {
          provide: PluginManagerService,
          useValue: { getPlugin, replaceConfig },
        },
        {
          provide: PrismaService,
          useValue: { realm: { findUniqueOrThrow: master } },
        },
        { provide: EventsService, useValue: { recordAdminEvent } },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(
      (req: AuthorizedAdminRequest, _res: Response, next: NextFunction) => {
        req.adminUser = {
          userId: 'admin-id',
        } as AuthorizedAdminRequest['adminUser'];
        next();
      },
    );
    app.useGlobalGuards(
      new AdminAuthorizationGuard(new Reflector(), {
        load,
        adminMfaPolicy: async () => ({ required: false }),
      } as unknown as AdminPrincipalService),
    );
    app.useGlobalPipes(
      new RequestInputPipe(),
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  }, 30_000);

  beforeEach(() => {
    jest.clearAllMocks();
    load.mockResolvedValue({
      kind: 'user',
      userId: 'admin-id',
      roles: ['super-admin'],
    });
    getPlugin.mockResolvedValue({
      name: 'example',
      config: null,
      enabled: false,
    });
  });
  afterAll(() => app.close());

  it('returns only the effective settings and leaves an unset row unchanged', async () => {
    await request(app.getHttpServer())
      .get(path)
      .expect(200, { config: {} })
      .expect('Cache-Control', 'no-store');
    expect(getPlugin).toHaveBeenCalledWith('example');
    expect(replaceConfig).not.toHaveBeenCalled();
    getPlugin.mockResolvedValue({ config: { region: 'east' }, enabled: true });
    await request(app.getHttpServer())
      .get(path)
      .expect(200, { config: { region: 'east' } });
  });

  it('refuses realm administrators even when a plugin has the name of their realm', async () => {
    load.mockResolvedValue({
      kind: 'user',
      roles: ['realm-admin'],
      realmIds: new Set(['example']),
    });
    await request(app.getHttpServer()).get(path).expect(403);
    await request(app.getHttpServer())
      .put(path)
      .send({ config: {} })
      .expect(403);
    expect(getPlugin).not.toHaveBeenCalled();
    expect(replaceConfig).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown plugin without recording a successful update', async () => {
    getPlugin.mockRejectedValueOnce(new NotFoundException());
    replaceConfig.mockRejectedValueOnce(new NotFoundException());
    await request(app.getHttpServer()).get(path).expect(404);
    await request(app.getHttpServer())
      .put(path)
      .send({ config: {} })
      .expect(404);
    expect(recordAdminEvent).not.toHaveBeenCalled();
  });

  it('applies system read and write separately to scoped keys', async () => {
    load.mockResolvedValue({
      kind: 'api-key',
      roles: [],
      userId: 'key-id',
      apiKey: { allRealms: true, permissions: new Set(['system:read']) },
    });
    await request(app.getHttpServer()).get(path).expect(200);
    await request(app.getHttpServer())
      .put(path)
      .send({ config: {} })
      .expect(403);
    expect(replaceConfig).not.toHaveBeenCalled();
    expect(recordAdminEvent).not.toHaveBeenCalled();
  });

  it('passes nested settings unchanged and audits only the target and actor in master', async () => {
    const config = { features: [true, null, { region: 'east' }], retries: 2 };
    await request(app.getHttpServer()).put(path).send({ config }).expect(204);
    expect(replaceConfig).toHaveBeenCalledWith('example', config);
    expect(master).toHaveBeenCalledWith({
      where: { name: 'master' },
      select: { id: true },
    });
    expect(recordAdminEvent.mock.calls).toEqual([
      [
        {
          realmId: 'master-id',
          adminUserId: 'admin-id',
          ipAddress: expect.any(String),
          operationType: 'UPDATE',
          resourceType: 'PLUGIN',
          resourcePath: 'plugins/example/config',
          always: true,
        },
      ],
    ]);
  });

  it.each([
    {},
    { config: null },
    { config: false },
    { config: 'text' },
    { config: [] },
    { config: {}, enabled: true },
  ])(
    'rejects a malformed replacement %j without a change or success event',
    async (body) => {
      await request(app.getHttpServer()).put(path).send(body).expect(400);
      expect(replaceConfig).not.toHaveBeenCalled();
      expect(recordAdminEvent).not.toHaveBeenCalled();
    },
  );
});
