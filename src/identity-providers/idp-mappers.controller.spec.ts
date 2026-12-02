import type { Realm } from '@prisma/client';
import { IdpMappersController } from './idp-mappers.controller.js';

describe('IdpMappersController', () => {
  const realm = { id: 'realm-1', name: 'acme' } as Realm;
  const service = {
    list: jest.fn().mockResolvedValue([]),
    get: jest.fn().mockResolvedValue({ id: 'm-1' }),
    create: jest.fn().mockResolvedValue({ id: 'm-1' }),
    update: jest.fn().mockResolvedValue({ id: 'm-1' }),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new IdpMappersController(service as any);
  const dto = {
    name: 'eng',
    mapperType: 'role',
    claim: 'groups',
    claimValue: 'engineering',
    target: 'developer',
  };

  it('hands every route to the service with the realm and alias', async () => {
    await controller.list(realm, 'entra');
    expect(service.list).toHaveBeenCalledWith(realm, 'entra');
    await controller.get(realm, 'entra', 'm-1');
    expect(service.get).toHaveBeenCalledWith(realm, 'entra', 'm-1');
    await controller.create(realm, 'entra', dto);
    expect(service.create).toHaveBeenCalledWith(realm, 'entra', dto);
    await controller.update(realm, 'entra', 'm-1', { syncMode: 'IMPORT' });
    expect(service.update).toHaveBeenCalledWith(realm, 'entra', 'm-1', {
      syncMode: 'IMPORT',
    });
    await expect(
      controller.remove(realm, 'entra', 'm-1'),
    ).resolves.toBeUndefined();
    expect(service.remove).toHaveBeenCalledWith(realm, 'entra', 'm-1');
  });
});
