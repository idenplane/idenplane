jest.mock('../crypto/jwk.service.js', () => ({ JwkService: jest.fn() }));

import { BadRequestException } from '@nestjs/common';
import { RealmsController } from './realms.controller.js';
import { EmailDeliveryException } from '../email/email-delivery.exception.js';

describe('RealmsController', () => {
  let controller: RealmsController;
  let realmsService: {
    create: jest.Mock;
    findAll: jest.Mock;
    findByName: jest.Mock;
    findByNameRaw: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
  };
  let exportService: {
    exportRealm: jest.Mock;
    exportRealmWithResult: jest.Mock;
  };
  let importService: { importRealm: jest.Mock };
  let emailService: { sendTestMessage: jest.Mock; sendTestEmail: jest.Mock };
  let themeService: { getAvailableThemes: jest.Mock };
  let themeEmail: { getSubject: jest.Mock; renderEmail: jest.Mock };
  let eventsService: { recordAdminEvent: jest.Mock };

  beforeEach(() => {
    realmsService = {
      create: jest.fn(),
      findAll: jest.fn(),
      findByName: jest.fn(),
      findByNameRaw: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    exportService = {
      exportRealm: jest.fn(),
      exportRealmWithResult: jest.fn(),
    };
    importService = { importRealm: jest.fn() };
    emailService = { sendTestMessage: jest.fn(), sendTestEmail: jest.fn() };
    themeService = { getAvailableThemes: jest.fn() };
    themeEmail = { getSubject: jest.fn(), renderEmail: jest.fn() };
    eventsService = {
      recordAdminEvent: jest.fn().mockResolvedValue(undefined),
    };

    controller = new RealmsController(
      realmsService as any,
      exportService as any,
      importService as any,
      emailService as any,
      themeService as any,
      themeEmail as any,
      eventsService as any,
    );
  });

  describe('create', () => {
    it('should call realmsService.create with dto', () => {
      const dto = { name: 'new-realm' };
      const expected = { id: 'r1', ...dto };
      realmsService.create.mockReturnValue(expected);

      const result = controller.create(dto);

      expect(realmsService.create).toHaveBeenCalledWith(dto);
      expect(result).toEqual(expected);
    });
  });

  describe('findAll', () => {
    const realms = [
      { id: 'r1', name: 'realm-one' },
      { id: 'r2', name: 'realm-two' },
      { id: 'm', name: 'master' },
    ];
    const principal = (roles: string[], realmIds: string[] = []) => ({
      adminPrincipal: {
        kind: 'user',
        userId: 'sample',
        username: 'sample',
        roles,
        realmIds: new Set(realmIds),
      },
    });

    it('lists every realm for a super-admin or view-only admin', async () => {
      realmsService.findAll.mockResolvedValue(realms);
      expect(
        await controller.findAll(principal(['super-admin']) as any),
      ).toEqual(realms);
      expect(await controller.findAll(principal(['view-only']) as any)).toEqual(
        realms,
      );
      expect(realmsService.findAll).toHaveBeenCalledWith();
    });

    it('lists only the assigned realms for a realm-admin', async () => {
      realmsService.findAll.mockResolvedValue(realms);
      expect(
        await controller.findAll(
          principal(['realm-admin'], ['r2', 'm']) as any,
        ),
      ).toEqual([{ id: 'r2', name: 'realm-two' }]);
    });

    it('lists nothing without a principal', async () => {
      realmsService.findAll.mockResolvedValue(realms);
      expect(await controller.findAll({} as any)).toEqual([]);
    });
  });

  describe('getThemes', () => {
    it('should call themeService.getAvailableThemes', () => {
      const expected = ['default', 'midnight'];
      themeService.getAvailableThemes.mockReturnValue(expected);

      const result = controller.getThemes();

      expect(themeService.getAvailableThemes).toHaveBeenCalledWith();
      expect(result).toEqual(expected);
    });
  });

  describe('findOne', () => {
    it('should call realmsService.findByName with realmName', () => {
      const expected = { id: 'r1', name: 'my-realm' };
      realmsService.findByName.mockReturnValue(expected);

      const result = controller.findOne('my-realm');

      expect(realmsService.findByName).toHaveBeenCalledWith('my-realm');
      expect(result).toEqual(expected);
    });
  });

  describe('update', () => {
    it('should call realmsService.update with realmName and dto', () => {
      const dto = { displayName: 'Updated Realm' };
      const expected = { id: 'r1', name: 'my-realm', ...dto };
      realmsService.update.mockReturnValue(expected);

      const result = controller.update('my-realm', dto);

      expect(realmsService.update).toHaveBeenCalledWith('my-realm', dto);
      expect(result).toEqual(expected);
    });
  });

  describe('remove', () => {
    it('should call realmsService.remove with realmName', () => {
      realmsService.remove.mockReturnValue(undefined);

      const result = controller.remove('my-realm');

      expect(realmsService.remove).toHaveBeenCalledWith('my-realm');
      expect(result).toBeUndefined();
    });
  });

  describe('exportRealm', () => {
    it('should call exportService.exportRealm with defaults when no query params', () => {
      const expected = { realm: 'my-realm', users: [] };
      exportService.exportRealm.mockReturnValue(expected);

      const result = controller.exportRealm('my-realm');

      expect(exportService.exportRealm).toHaveBeenCalledWith('my-realm', {
        includeUsers: false,
        includeSecrets: false,
      });
      expect(result).toEqual(expected);
    });

    it('should convert "true" string to boolean true for includeUsers', () => {
      exportService.exportRealm.mockReturnValue({});

      controller.exportRealm('my-realm', 'true', undefined);

      expect(exportService.exportRealm).toHaveBeenCalledWith('my-realm', {
        includeUsers: true,
        includeSecrets: false,
      });
    });

    it('should convert "true" string to boolean true for includeSecrets', () => {
      exportService.exportRealm.mockReturnValue({});

      controller.exportRealm('my-realm', undefined, 'true');

      expect(exportService.exportRealm).toHaveBeenCalledWith('my-realm', {
        includeUsers: false,
        includeSecrets: true,
      });
    });

    it('should convert both "true" strings to booleans', () => {
      exportService.exportRealm.mockReturnValue({});

      controller.exportRealm('my-realm', 'true', 'true');

      expect(exportService.exportRealm).toHaveBeenCalledWith('my-realm', {
        includeUsers: true,
        includeSecrets: true,
      });
    });
  });

  describe('importRealm', () => {
    it('should call importService.importRealm with body and overwrite false by default', async () => {
      const body = { realm: 'imported' };
      const expected = { success: true };
      importService.importRealm.mockResolvedValue(expected);

      const result = await controller.importRealm(body);

      expect(importService.importRealm).toHaveBeenCalledWith(body, {
        overwrite: false,
        credentialsPassphrase: undefined,
      });
      expect(result).toEqual(expected);
      expect(eventsService.recordAdminEvent).not.toHaveBeenCalled();
    });

    it('should pass overwrite true when query param is "true"', async () => {
      const body = { realm: 'imported' };
      importService.importRealm.mockResolvedValue({});

      await controller.importRealm(body, 'true');

      expect(importService.importRealm).toHaveBeenCalledWith(body, {
        overwrite: true,
        credentialsPassphrase: undefined,
      });
    });

    it('passes the passphrase header on and records a credentials import', async () => {
      const body = { realm: 'imported' };
      importService.importRealm.mockResolvedValue({
        realmName: 'imported',
        credentialsImported: 3,
      });
      realmsService.findByNameRaw.mockResolvedValue({ id: 'r9' });

      await controller.importRealm(body, undefined, 'a long passphrase', {
        ip: '203.0.113.7',
        adminUser: { userId: 'admin-1' },
      } as any);

      expect(importService.importRealm).toHaveBeenCalledWith(body, {
        overwrite: false,
        credentialsPassphrase: 'a long passphrase',
      });
      expect(eventsService.recordAdminEvent).toHaveBeenCalledWith({
        realmId: 'r9',
        adminUserId: 'admin-1',
        operationType: 'CREATE',
        resourceType: 'REALM',
        resourcePath: '/admin/realms/import',
        representation: {
          action: 'import-credentials',
          overwrite: false,
          usersWithCredentials: 3,
        },
        ipAddress: '203.0.113.7',
        always: true,
      });
      // The passphrase never reaches the trail.
      expect(
        JSON.stringify(eventsService.recordAdminEvent.mock.calls),
      ).not.toContain('a long passphrase');
    });
  });

  describe('exportRealmWithOptions', () => {
    const req = {
      ip: '203.0.113.7',
      adminUser: { userId: 'admin-1' },
    } as any;

    it('exports without credentials like GET, with no admin event', async () => {
      exportService.exportRealmWithResult.mockResolvedValue({
        realmId: 'r1',
        data: { version: 2 },
        credentialUsers: 0,
      });

      const result = await controller.exportRealmWithOptions(
        'my-realm',
        { includeUsers: true, passphrase: 'ignored without the option' },
        req,
      );

      expect(result).toEqual({ version: 2 });
      expect(exportService.exportRealmWithResult).toHaveBeenCalledWith(
        'my-realm',
        { includeUsers: true, includeSecrets: false },
      );
      expect(eventsService.recordAdminEvent).not.toHaveBeenCalled();
    });

    it('passes the passphrase to the export and records the event without it', async () => {
      exportService.exportRealmWithResult.mockResolvedValue({
        realmId: 'r1',
        data: { version: 2, credentials: {} },
        credentialUsers: 2,
      });

      await controller.exportRealmWithOptions(
        'my-realm',
        { includeCredentials: true, passphrase: 'correct horse battery' },
        req,
      );

      expect(exportService.exportRealmWithResult).toHaveBeenCalledWith(
        'my-realm',
        {
          includeUsers: false,
          includeSecrets: false,
          credentialsPassphrase: 'correct horse battery',
        },
      );
      expect(eventsService.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          realmId: 'r1',
          adminUserId: 'admin-1',
          resourcePath: '/admin/realms/my-realm/export',
          representation: {
            action: 'export-credentials',
            includeSecrets: false,
            usersWithCredentials: 2,
          },
          always: true,
        }),
      );
      expect(
        JSON.stringify(eventsService.recordAdminEvent.mock.calls),
      ).not.toContain('correct horse battery');
    });
  });

  describe('sendTestEmail', () => {
    it.each([[''], [undefined], ['not-an-email'], [42]])(
      'is a 400 when "to" is %p',
      async (to) => {
        await expect(
          controller.sendTestEmail('my-realm', to),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(emailService.sendTestMessage).not.toHaveBeenCalled();
      },
    );

    it('passes a delivery failure through as an error, never a 200', async () => {
      realmsService.findByName.mockResolvedValue({ name: 'my-realm' });
      themeEmail.getSubject.mockReturnValue('Subject');
      themeEmail.renderEmail.mockReturnValue('<p>x</p>');
      emailService.sendTestMessage.mockRejectedValue(
        new EmailDeliveryException('The test email could not be sent: x'),
      );

      await expect(
        controller.sendTestEmail('my-realm', 'user@example.com'),
      ).rejects.toBeInstanceOf(EmailDeliveryException);
    });

    it('accepts an address without a TLD, as dev mail catchers use', async () => {
      realmsService.findByName.mockResolvedValue({ name: 'my-realm' });
      emailService.sendTestMessage.mockResolvedValue(undefined);

      await controller.sendTestEmail('my-realm', 'admin@localhost');

      expect(emailService.sendTestMessage).toHaveBeenCalledWith(
        'my-realm',
        'admin@localhost',
        undefined,
        undefined,
      );
    });

    it('should send test email and return success message', async () => {
      const realm = { id: 'r1', name: 'my-realm', theme: 'default' };
      realmsService.findByName.mockResolvedValue(realm);
      themeEmail.getSubject.mockReturnValue('Test Email Subject');
      themeEmail.renderEmail.mockReturnValue('<h1>Test</h1>');
      emailService.sendTestMessage.mockResolvedValue(undefined);

      const result = await controller.sendTestEmail(
        'my-realm',
        'user@example.com',
      );

      expect(realmsService.findByName).toHaveBeenCalledWith('my-realm');
      expect(themeEmail.getSubject).toHaveBeenCalledWith(
        realm,
        'testEmailSubject',
      );
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        realm,
        'test-email',
        {},
      );
      expect(emailService.sendTestMessage).toHaveBeenCalledWith(
        'my-realm',
        'user@example.com',
        'Test Email Subject',
        '<h1>Test</h1>',
      );
      expect(result).toEqual({
        success: true,
        message: 'Test email sent successfully',
      });
    });
  });
});
