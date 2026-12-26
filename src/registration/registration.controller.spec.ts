import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { RegistrationController } from './registration.controller.js';
import type { RegisterDto } from './dto/register.dto.js';

/** Metadata key set by @HttpCode() (HTTP_CODE_METADATA in @nestjs/common). */
const HTTP_CODE_METADATA = '__httpCode__';

function makeReq(remoteAddress = '198.51.100.7'): Request {
  return {
    headers: { 'x-forwarded-for': '1.2.3.4' },
    socket: { remoteAddress },
  } as unknown as Request;
}

describe('RegistrationController', () => {
  let controller: RegistrationController;
  let service: {
    register: jest.Mock;
    verifyEmail: jest.Mock;
    resendVerificationEmail: jest.Mock;
    getEnabledRegistrationFields: jest.Mock;
    getPendingRegistrations: jest.Mock;
    approveRegistration: jest.Mock;
    rejectRegistration: jest.Mock;
    getRegistrationFields: jest.Mock;
    createRegistrationField: jest.Mock;
    updateRegistrationField: jest.Mock;
    deleteRegistrationField: jest.Mock;
  };
  const realm = { id: 'realm-1', name: 'acme' } as Realm;
  const dto = {
    username: 'jdoe',
    email: 'jdoe@example.com',
    password: 'pw',
  } as RegisterDto;
  const savedTrustedProxies = process.env.TRUSTED_PROXIES;

  beforeAll(() => {
    // Default deployment: X-Forwarded-For is not trusted.
    delete process.env.TRUSTED_PROXIES;
  });

  afterAll(() => {
    if (savedTrustedProxies !== undefined) {
      process.env.TRUSTED_PROXIES = savedTrustedProxies;
    }
  });

  beforeEach(() => {
    service = {
      register: jest.fn(),
      verifyEmail: jest.fn(),
      resendVerificationEmail: jest.fn(),
      getEnabledRegistrationFields: jest.fn(),
      getPendingRegistrations: jest.fn(),
      approveRegistration: jest.fn(),
      rejectRegistration: jest.fn(),
      getRegistrationFields: jest.fn(),
      createRegistrationField: jest.fn(),
      updateRegistrationField: jest.fn(),
      deleteRegistrationField: jest.fn(),
    };
    controller = new RegistrationController(service as any);
  });

  describe('register', () => {
    it('says verification needs an administrator when email could not be sent', async () => {
      service.register.mockResolvedValue({
        userId: 'u1',
        requiresApproval: false,
        emailSent: false,
      });
      const result = await controller.register(
        { ...realm, requireEmailVerification: true },
        dto,
        makeReq(),
      );
      expect(result.message).toContain('An administrator must verify');
      expect(result.message).not.toContain('check your email');
    });

    it('requires terms acceptance when the realm has terms of service', async () => {
      const tosRealm = {
        ...realm,
        termsOfServiceUrl: 'https://acme.test/tos',
      } as Realm;

      await expect(
        controller.register(tosRealm, { ...dto }, makeReq()),
      ).rejects.toThrow(
        new BadRequestException('You must accept the terms of service'),
      );
      expect(service.register).not.toHaveBeenCalled();
    });

    it('does not require acceptance for a terms URL the hosted form refuses', async () => {
      service.register.mockResolvedValue({
        userId: 'u1',
        requiresApproval: false,
        emailSent: true,
      });
      await expect(
        controller.register(
          { ...realm, termsOfServiceUrl: 'example.com/terms' },
          dto,
          makeReq(),
        ),
      ).resolves.toMatchObject({ userId: 'u1' });
    });

    it('accepts registration when terms are accepted', async () => {
      const tosRealm = {
        ...realm,
        termsOfServiceUrl: 'https://acme.test/tos',
      } as Realm;
      service.register.mockResolvedValue({
        userId: 'u1',
        requiresApproval: false,
        emailSent: true,
      });

      await expect(
        controller.register(
          tosRealm,
          { ...dto, acceptTerms: true } as RegisterDto,
          makeReq(),
        ),
      ).resolves.toMatchObject({ userId: 'u1' });
    });

    it('passes the socket IP (not a spoofable X-Forwarded-For) as remoteIp', async () => {
      service.register.mockResolvedValue({
        userId: 'u1',
        requiresApproval: false,
        emailSent: false,
      });

      await controller.register(realm, dto, makeReq('198.51.100.7'));

      expect(service.register).toHaveBeenCalledWith(realm, dto, {
        remoteIp: '198.51.100.7',
      });
    });

    it('returns the normal success message when no approval is needed', async () => {
      service.register.mockResolvedValue({
        userId: 'u1',
        requiresApproval: false,
        emailSent: true,
      });

      await expect(controller.register(realm, dto, makeReq())).resolves.toEqual(
        {
          message:
            'Registration successful! Please check your email to verify your account.',
          userId: 'u1',
          requiresApproval: false,
          emailSent: true,
        },
      );
    });

    it('returns the approval message when admin approval is required', async () => {
      service.register.mockResolvedValue({
        userId: 'u2',
        requiresApproval: true,
        emailSent: false,
      });

      const res = await controller.register(realm, dto, makeReq());
      expect(res.message).toContain('after admin approval');
      expect(res.requiresApproval).toBe(true);
      expect(res.emailSent).toBe(false);
    });

    it.each([
      ['disabled registration', new ForbiddenException('disabled')],
      ['duplicate user', new ConflictException('taken')],
    ])('propagates service errors (%s)', async (_label, err) => {
      service.register.mockRejectedValue(err);
      await expect(controller.register(realm, dto, makeReq())).rejects.toBe(
        err,
      );
    });

    it('responds 201', () => {
      expect(
        Reflect.getMetadata(
          HTTP_CODE_METADATA,
          RegistrationController.prototype.register,
        ),
      ).toBe(HttpStatus.CREATED);
    });
  });

  describe('verifyEmail', () => {
    it('rejects an invalid or expired token with BadRequest', async () => {
      service.verifyEmail.mockResolvedValue({ success: false });
      await expect(
        controller.verifyEmail(realm, { token: 'bad' }),
      ).rejects.toThrow(
        new BadRequestException('Invalid or expired verification token'),
      );
      expect(service.verifyEmail).toHaveBeenCalledWith(realm, 'bad');
    });

    it('returns the user id on success', async () => {
      service.verifyEmail.mockResolvedValue({ success: true, userId: 'u1' });
      await expect(
        controller.verifyEmail(realm, { token: 'good' }),
      ).resolves.toEqual({
        message: 'Email verified successfully. You can now log in.',
        userId: 'u1',
      });
    });
  });

  describe('resendVerification', () => {
    const generic = {
      message:
        'If that email exists and is unverified, a verification email has been sent.',
    };

    it('returns the same response whether or not an email was sent (no enumeration)', async () => {
      service.resendVerificationEmail.mockResolvedValueOnce({ sent: true });
      const sent = await controller.resendVerification(realm, {
        email: 'known@x.test',
      });
      service.resendVerificationEmail.mockResolvedValueOnce({ sent: false });
      const notSent = await controller.resendVerification(realm, {
        email: 'ghost@x.test',
      });

      expect(sent).toEqual(generic);
      expect(notSent).toEqual(generic);
      expect(service.resendVerificationEmail).toHaveBeenNthCalledWith(
        1,
        realm,
        'known@x.test',
      );
      expect(service.resendVerificationEmail).toHaveBeenNthCalledWith(
        2,
        realm,
        'ghost@x.test',
      );
    });
  });

  describe('getPublicRegistrationFields', () => {
    it('omits an invalid stored default but keeps the field required', async () => {
      service.getEnabledRegistrationFields.mockResolvedValue([
        {
          id: 'age',
          realmId: realm.id,
          name: 'age',
          displayName: 'Age',
          type: 'number',
          required: true,
          defaultValue: 'abc',
        },
      ]);
      await expect(
        controller.getPublicRegistrationFields(realm),
      ).resolves.toMatchObject([
        { name: 'age', type: 'number', required: true, defaultValue: null },
      ]);
    });

    it('does not give API forms a refused pattern or an unusable select', async () => {
      service.getEnabledRegistrationFields.mockResolvedValue([
        {
          realmId: realm.id,
          name: 'dept',
          displayName: '',
          type: 'select',
          required: true,
          options: [],
          validationPattern: '(a+)+',
        },
      ]);
      await expect(
        controller.getPublicRegistrationFields(realm),
      ).resolves.toMatchObject([
        {
          name: 'dept',
          displayName: 'dept',
          type: 'text',
          required: true,
          validationPattern: null,
        },
      ]);
    });

    it('exposes only presentation properties of enabled fields', async () => {
      service.getEnabledRegistrationFields.mockResolvedValue([
        {
          id: 'f1',
          realmId: 'realm-1',
          name: 'dept',
          displayName: 'Department',
          type: 'select',
          required: true,
          placeholder: 'Pick',
          helpText: 'Your team',
          options: ['R&D', 'Ops'],
          validationPattern: '^.+$',
          defaultValue: 'R&D',
          sortOrder: 1,
          enabled: true,
        },
      ]);

      await expect(
        controller.getPublicRegistrationFields(realm),
      ).resolves.toEqual([
        {
          name: 'dept',
          displayName: 'Department',
          type: 'select',
          required: true,
          placeholder: 'Pick',
          helpText: 'Your team',
          options: ['R&D', 'Ops'],
          validationPattern: '^.+$',
          defaultValue: 'R&D',
        },
      ]);
      expect(service.getEnabledRegistrationFields).toHaveBeenCalledWith(realm);
    });
  });

  describe('getPendingRegistrations', () => {
    it('defaults paging to skip=0, take=20', async () => {
      service.getPendingRegistrations.mockResolvedValue({
        users: [],
        total: 0,
      });
      await expect(controller.getPendingRegistrations(realm)).resolves.toEqual({
        users: [],
        total: 0,
      });
      expect(service.getPendingRegistrations).toHaveBeenCalledWith(
        realm,
        0,
        20,
      );
    });

    it('passes the resolved first/max as skip and take', async () => {
      service.getPendingRegistrations.mockResolvedValue({
        users: [],
        total: 0,
      });
      await controller.getPendingRegistrations(realm, { first: 40, max: 10 });
      expect(service.getPendingRegistrations).toHaveBeenCalledWith(
        realm,
        40,
        10,
      );
    });
  });

  describe('approve / reject', () => {
    it('delegates approval with the realm, user id and note', async () => {
      service.approveRegistration.mockResolvedValue({
        success: true,
        note: 'ok',
      });
      await expect(
        controller.approveRegistration(realm, 'u1', { note: 'ok' }),
      ).resolves.toEqual({ success: true, note: 'ok' });
      expect(service.approveRegistration).toHaveBeenCalledWith(realm, 'u1', {
        note: 'ok',
      });
    });

    it('propagates NotFound for an unknown pending user', async () => {
      service.rejectRegistration.mockRejectedValue(new NotFoundException());
      await expect(
        controller.rejectRegistration(realm, 'nope', { reason: 'spam' }),
      ).rejects.toThrow(NotFoundException);
      expect(service.rejectRegistration).toHaveBeenCalledWith(realm, 'nope', {
        reason: 'spam',
      });
    });

    it('delegates rejection', async () => {
      service.rejectRegistration.mockResolvedValue({ success: true });
      await expect(
        controller.rejectRegistration(realm, 'u1', {}),
      ).resolves.toEqual({ success: true });
    });
  });

  describe('admin field CRUD', () => {
    it('lists all fields', async () => {
      service.getRegistrationFields.mockResolvedValue([{ id: 'f1' }]);
      await expect(controller.getAllRegistrationFields(realm)).resolves.toEqual(
        [{ id: 'f1' }],
      );
      expect(service.getRegistrationFields).toHaveBeenCalledWith(realm);
    });

    it('creates a field', async () => {
      const body = { name: 'dept', displayName: 'Department' } as any;
      service.createRegistrationField.mockResolvedValue({ id: 'f1' });
      await expect(
        controller.createRegistrationField(realm, body),
      ).resolves.toEqual({ id: 'f1' });
      expect(service.createRegistrationField).toHaveBeenCalledWith(realm, body);
    });

    it('updates a field', async () => {
      const body = { displayName: 'New' } as any;
      service.updateRegistrationField.mockResolvedValue({ id: 'f1' });
      await expect(
        controller.updateRegistrationField(realm, 'f1', body),
      ).resolves.toEqual({ id: 'f1' });
      expect(service.updateRegistrationField).toHaveBeenCalledWith(
        realm,
        'f1',
        body,
      );
    });

    it('deletes a field and reports it', async () => {
      service.deleteRegistrationField.mockResolvedValue(undefined);
      await expect(
        controller.deleteRegistrationField(realm, 'f1'),
      ).resolves.toEqual({ deleted: true });
      expect(service.deleteRegistrationField).toHaveBeenCalledWith(realm, 'f1');
    });

    it('propagates NotFound from delete', async () => {
      service.deleteRegistrationField.mockRejectedValue(
        new NotFoundException(),
      );
      await expect(
        controller.deleteRegistrationField(realm, 'nope'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
