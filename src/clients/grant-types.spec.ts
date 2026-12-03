import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateClientDto } from './dto/create-client.dto.js';
import { UpdateClientDto } from './dto/update-client.dto.js';
import {
  CLIENT_GRANT_TYPES,
  DEVICE_CODE_GRANT_TYPE,
  MFA_OTP_GRANT_TYPE,
  SUPPORTED_GRANT_TYPES,
  partitionClientGrantTypes,
} from './grant-types.js';

async function grantTypeErrors(
  dto: typeof CreateClientDto | typeof UpdateClientDto,
  grantTypes: unknown,
) {
  const errors = await validate(
    plainToInstance(dto, { clientId: 'my-client', grantTypes }) as object,
  );
  return errors.filter((e) => e.property === 'grantTypes');
}

describe('client grantTypes', () => {
  it('lists every grant type discovery publishes, the API key grant, the JWT bearer grant, device code and token exchange among them', () => {
    expect(SUPPORTED_GRANT_TYPES).toEqual([
      'authorization_code',
      'client_credentials',
      'password',
      'refresh_token',
      'urn:ietf:params:oauth:grant-type:device_code',
      'urn:ietf:params:oauth:grant-type:token-exchange',
      'urn:idenplane:params:oauth:grant-type:api-key',
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    ]);
  });

  describe.each([
    ['create', CreateClientDto],
    ['update', UpdateClientDto],
  ])('on %s', (_, dto) => {
    it.each(CLIENT_GRANT_TYPES.map((g) => [g]))('accepts %s', async (g) => {
      expect(await grantTypeErrors(dto, [g])).toHaveLength(0);
    });

    it('accepts the device_code alias and the MFA continuation', async () => {
      expect(
        await grantTypeErrors(dto, ['device_code', MFA_OTP_GRANT_TYPE]),
      ).toHaveLength(0);
    });

    it('accepts an empty list and a missing one', async () => {
      expect(await grantTypeErrors(dto, [])).toHaveLength(0);
      expect(await grantTypeErrors(dto, undefined)).toHaveLength(0);
    });

    it.each([
      ['an unknown grant type', ['authorization_code', 'implicit']],
      ['a misspelling', ['client-credentials']],
      ['a different case', ['Password']],
      ['an empty string', ['']],
    ])('refuses %s', async (_label, grantTypes) => {
      const errors = await grantTypeErrors(dto, grantTypes);
      expect(errors).toHaveLength(1);
      expect(Object.values(errors[0].constraints ?? {}).join()).toContain(
        'each value in grantTypes must be one of',
      );
    });
  });
});

describe('partitionClientGrantTypes', () => {
  it('keeps the grant types a client may list, in order, and returns the rest', () => {
    expect(
      partitionClientGrantTypes([
        'implicit',
        'refresh_token',
        'authorization_code',
        DEVICE_CODE_GRANT_TYPE,
        'device_code',
        MFA_OTP_GRANT_TYPE,
        'urn:example:custom',
      ]),
    ).toEqual({
      supported: [
        'refresh_token',
        'authorization_code',
        DEVICE_CODE_GRANT_TYPE,
        'device_code',
        MFA_OTP_GRANT_TYPE,
      ],
      unsupported: ['implicit', 'urn:example:custom'],
    });
  });

  it('drops duplicates and empty values', () => {
    expect(
      partitionClientGrantTypes([
        'password',
        '',
        'password',
        'implicit',
        'implicit',
      ]),
    ).toEqual({ supported: ['password'], unsupported: ['implicit'] });
  });

  it('handles an empty list', () => {
    expect(partitionClientGrantTypes([])).toEqual({
      supported: [],
      unsupported: [],
    });
  });
});
