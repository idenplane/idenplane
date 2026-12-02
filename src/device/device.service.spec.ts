import { BadRequestException } from '@nestjs/common';
import { DeviceService } from './device.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

describe('DeviceService', () => {
  let service: DeviceService;
  let prisma: MockPrismaService;

  const mockRealm: Realm = { id: 'realm-1', name: 'test-realm' } as Realm;
  const mockClient = {
    id: 'client-db-id',
    realmId: 'realm-1',
    clientId: 'test-client',
    enabled: true,
    grantTypes: ['urn:ietf:params:oauth:grant-type:device_code'],
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    service = new DeviceService(prisma as any);
  });

  describe('initiateDeviceAuth', () => {
    it('should create a device code for a client with the device_code grant type', async () => {
      prisma.deviceCode.create.mockResolvedValue({
        id: 'device-1',
        deviceCode: 'mock-device-code',
        userCode: 'ABCD-EFGH',
        clientId: mockClient.id,
        realmId: mockRealm.id,
        scope: null,
        expiresAt: new Date(Date.now() + 600_000),
        interval: 5,
        approved: false,
        denied: false,
        userId: null,
        createdAt: new Date(),
      } as any);

      const result = await service.initiateDeviceAuth(
        mockRealm,
        mockClient as any,
        'openid profile',
      );

      expect(prisma.deviceCode.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          deviceCode: expect.any(String),
          userCode: expect.any(String),
          clientId: 'client-db-id',
          realmId: 'realm-1',
          scope: 'openid profile',
          expiresAt: expect.any(Date),
          interval: 5,
        }),
      });
      expect(result).toEqual({
        device_code: expect.any(String),
        user_code: expect.any(String),
        verification_uri: expect.stringContaining('/realms/test-realm/device'),
        verification_uri_complete: expect.stringContaining(
          '/realms/test-realm/device?user_code=',
        ),
        expires_in: 600,
        interval: 5,
      });
    });

    it('should throw BadRequestException when client does not support device_code grant', async () => {
      const client = { ...mockClient, grantTypes: ['authorization_code'] };

      await expect(
        service.initiateDeviceAuth(mockRealm, client as any),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.initiateDeviceAuth(mockRealm, client as any),
      ).rejects.toThrow('Client does not support device authorization');
    });
  });
});
