import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { CreateScimTokenDto } from './dto/scim.dto.js';
import { ScimProvisioningController } from './scim-provisioning.controller.js';
import { ScimTokensService } from './scim-tokens.service.js';

describe('SCIM provisioning token creation', () => {
  // Use the controller's emitted body type, as Nest does. Supplying the DTO
  // directly would miss a type-only import that emits Function instead.
  const [, metatype] = Reflect.getMetadata(
    PARAMTYPES_METADATA,
    ScimProvisioningController.prototype,
    'createToken',
  ) as (new () => object)[];
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const validate = (body: unknown): Promise<CreateScimTokenDto> =>
    pipe.transform(body, { type: 'body', metatype });

  it('keeps the submitted name when it is the only field', async () => {
    expect(metatype).toBe(CreateScimTokenDto);
    const dto = await validate({ name: 'Directory sync' });
    expect(dto.name).toBe('Directory sync');
  });

  function setup() {
    const token = {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: { data: object }) =>
        Promise.resolve({ id: 'token-1', ...data }),
      ),
    };
    const events = { recordAdminEvent: jest.fn() };
    const service = new ScimTokensService(
      { scimProvisioningToken: token } as never,
      events as never,
    );
    return { service, token, events };
  }

  it('stores the four explicit permissions for a new API token with scopes omitted', async () => {
    const { service, token } = setup();
    await service.createToken('realm-1', await validate({ name: 'Sync' }));
    expect(token.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scopes: ['users:read', 'users:write', 'groups:read', 'groups:write'],
      }),
    });
  });

  it('persists the console fields and converts the expiry to a date', async () => {
    const { service, token, events } = setup();
    const body = {
      name: 'Directory import',
      description: 'Read the directory',
      scopes: ['users:read'],
      expiresAt: '2030-06-15',
    };

    await service.createToken('realm-1', await validate(body));

    expect(token.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ...body,
        realmId: 'realm-1',
        enabled: true,
        expiresAt: new Date('2030-06-15T00:00:00.000Z'),
      }),
    });
    expect(events.recordAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        representation: { name: body.name, scopes: body.scopes },
      }),
    );
  });

  it.each([
    {},
    { name: '' },
    { name: 'Sync', scopes: [42] },
    { name: 'Sync', scopes: null },
    { name: 'Sync', scopes: [] },
    { name: 'Sync', scopes: ['users:read', 'groups:*'] },
    { name: 'Sync', scopes: ['urn:scim:schemas:core:1.0:Users'] },
    { name: 'Sync', expiresAt: 'invalid' },
    { name: 'Sync', enabled: false },
  ])('rejects invalid settings %j', async (body) => {
    await expect(validate(body)).rejects.toThrow(BadRequestException);
  });
});
