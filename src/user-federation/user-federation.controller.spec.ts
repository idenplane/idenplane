import { BadRequestException } from '@nestjs/common';
import { SECRET_PLACEHOLDER } from '../realms/secret-placeholder.js';
import { UserFederationController } from './user-federation.controller.js';

describe('UserFederationController', () => {
  let controller: UserFederationController;
  let service: {
    create: jest.Mock;
    findAll: jest.Mock;
    findById: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
    testConnection: jest.Mock;
    syncUsers: jest.Mock;
    listMappers: jest.Mock;
    createMapper: jest.Mock;
    updateMapper: jest.Mock;
    removeMapper: jest.Mock;
  };

  beforeEach(() => {
    service = {
      create: jest.fn(),
      findAll: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
      testConnection: jest.fn(),
      syncUsers: jest.fn(),
      listMappers: jest.fn(),
      createMapper: jest.fn(),
      updateMapper: jest.fn(),
      removeMapper: jest.fn(),
    };
    controller = new UserFederationController(service as any);
  });

  describe('create', () => {
    it('should call service.create with realmName and dto', () => {
      const dto = { name: 'LDAP', type: 'ldap' };
      service.create.mockResolvedValue({ id: 'fed-1' });

      controller.create('test-realm', dto as any);

      expect(service.create).toHaveBeenCalledWith('test-realm', dto);
    });
  });

  describe('findAll', () => {
    it('should call service.findAll with realmName', () => {
      service.findAll.mockResolvedValue([]);
      controller.findAll('test-realm');
      expect(service.findAll).toHaveBeenCalledWith('test-realm');
    });
  });

  describe('findOne', () => {
    it('returns the last attempt and the earlier successful sync without the bind password', async () => {
      const history = {
        lastSyncAt: new Date('2026-12-20T12:00:00Z'),
        lastSyncOk: false,
        lastSuccessfulSyncAt: new Date('2026-12-19T12:00:00Z'),
      };
      const row = { ...history, bindCredential: 'private' };
      service.findById.mockResolvedValue(row);
      service.findAll.mockResolvedValue([row]);

      const provider = await controller.findOne('test-realm', 'fed-1');
      expect(provider).toMatchObject(history);
      expect(provider.bindCredential).toBe(SECRET_PLACEHOLDER);
      expect(await controller.findAll('test-realm')).toEqual([provider]);
    });

    it('should call service.findById with realmName and id', () => {
      service.findById.mockResolvedValue({});
      controller.findOne('test-realm', 'fed-1');
      expect(service.findById).toHaveBeenCalledWith('test-realm', 'fed-1');
    });
  });

  describe('update', () => {
    it('should call service.update', () => {
      const dto = { name: 'Updated LDAP' };
      service.update.mockResolvedValue({});
      controller.update('test-realm', 'fed-1', dto);
      expect(service.update).toHaveBeenCalledWith('test-realm', 'fed-1', dto);
    });
  });

  describe('remove', () => {
    it('should call service.remove', () => {
      service.remove.mockResolvedValue({});
      controller.remove('test-realm', 'fed-1');
      expect(service.remove).toHaveBeenCalledWith('test-realm', 'fed-1');
    });
  });

  describe('testConnection', () => {
    it('should call service.testConnection', () => {
      service.testConnection.mockResolvedValue({ success: true });
      controller.testConnection('test-realm', 'fed-1');
      expect(service.testConnection).toHaveBeenCalledWith(
        'test-realm',
        'fed-1',
      );
    });
  });

  describe('sync', () => {
    const req = { adminUser: { userId: 'admin-1' }, ip: '198.51.100.4' };

    it('runs a full sync by default, as the calling admin', () => {
      service.syncUsers.mockResolvedValue({ synced: 10 });
      void controller.sync('test-realm', 'fed-1', undefined, req as never);
      expect(service.syncUsers).toHaveBeenCalledWith(
        'test-realm',
        'fed-1',
        'full',
        { adminUserId: 'admin-1', ipAddress: '198.51.100.4' },
      );
    });

    it('runs a changed-users sync on request', () => {
      void controller.sync('test-realm', 'fed-1', 'changed', req as never);
      expect(service.syncUsers).toHaveBeenCalledWith(
        'test-realm',
        'fed-1',
        'changed',
        expect.anything(),
      );
    });

    it('rejects an unknown mode', () => {
      expect(() =>
        controller.sync('test-realm', 'fed-1', 'delta', req as never),
      ).toThrow(BadRequestException);
      expect(service.syncUsers).not.toHaveBeenCalled();
    });
  });

  describe('mappers', () => {
    it('passes the mapper calls through', () => {
      const dto = { name: 'x', mapperType: 'group-ldap-mapper' };
      void controller.listMappers('r', 'f');
      void controller.createMapper('r', 'f', dto);
      void controller.updateMapper('r', 'f', 'm', dto);
      void controller.removeMapper('r', 'f', 'm');
      expect(service.listMappers).toHaveBeenCalledWith('r', 'f');
      expect(service.createMapper).toHaveBeenCalledWith('r', 'f', dto);
      expect(service.updateMapper).toHaveBeenCalledWith('r', 'f', 'm', dto);
      expect(service.removeMapper).toHaveBeenCalledWith('r', 'f', 'm');
    });
  });
});
