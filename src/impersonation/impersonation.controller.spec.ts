import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import type { Request } from 'express';
import { ImpersonationController } from './impersonation.controller.js';
import type { ImpersonationService } from './impersonation.service.js';

describe('ImpersonationController', () => {
  const realm = { id: 'realm-1' } as Realm;
  const listActive = jest.fn();
  const endImpersonation = jest.fn();
  const controller = new ImpersonationController({
    listActive,
    endImpersonation,
  } as unknown as ImpersonationService);

  const req = {
    adminUser: { userId: 'admin-1' },
    query: { adminUserId: 'admin-2' },
    socket: { remoteAddress: '127.0.0.1' },
    headers: {},
  } as unknown as Request;

  it('lists sessions for the authenticated admin even when the query names a different one', () => {
    controller.listActive(realm, 'target-1', req);
    expect(listActive).toHaveBeenCalledWith(realm, 'admin-1', 'target-1');
  });

  it('ends the requested impersonation as the authenticated admin', async () => {
    await controller.endImpersonation(
      realm,
      { impersonationSessionId: 'imp-1' },
      req,
    );
    expect(endImpersonation).toHaveBeenCalledWith(
      realm,
      'imp-1',
      'admin-1',
      '127.0.0.1',
    );
  });

  it('requires an authenticated admin identity', () => {
    expect(() =>
      controller.listActive(realm, 'target-1', {} as Request),
    ).toThrow(UnauthorizedException);
  });
});
