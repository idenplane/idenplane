import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateClientDto } from './dto/create-client.dto.js';
import { UpdateClientDto } from './dto/update-client.dto.js';
import {
  CLIENT_GRANT_TYPES,
  DEVICE_CODE_GRANT_TYPE,
  REMOVED_GRANT_TYPES,
  SUPPORTED_GRANT_TYPES,
  partitionClientGrantTypes,
  withoutRemovedGrantTypes,
} from './grant-types.js';

const MFA_OTP_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:mfa-otp';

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

    it('accepts the device_code alias', async () => {
      expect(await grantTypeErrors(dto, ['device_code'])).toHaveLength(0);
    });

    it.each([
      ['the password grant', ['authorization_code', 'password']],
      ['its MFA continuation', [MFA_OTP_GRANT_TYPE]],
      ['the short mfa_otp name', ['mfa_otp']],
    ])('refuses %s, removed in 1.0', async (_label, grantTypes) => {
      const errors = await grantTypeErrors(dto, grantTypes);
      expect(errors).toHaveLength(1);
      expect(Object.values(errors[0].constraints ?? {}).join()).toContain(
        'each value in grantTypes must be one of',
      );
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
        'password',
        'urn:example:custom',
      ]),
    ).toEqual({
      supported: [
        'refresh_token',
        'authorization_code',
        DEVICE_CODE_GRANT_TYPE,
        'device_code',
      ],
      // The password grant and its continuation, removed in 1.0, too.
      unsupported: [
        'implicit',
        MFA_OTP_GRANT_TYPE,
        'password',
        'urn:example:custom',
      ],
    });
  });

  it('drops duplicates and empty values', () => {
    expect(
      partitionClientGrantTypes([
        'refresh_token',
        '',
        'refresh_token',
        'implicit',
        'implicit',
      ]),
    ).toEqual({ supported: ['refresh_token'], unsupported: ['implicit'] });
  });

  it('handles an empty list', () => {
    expect(partitionClientGrantTypes([])).toEqual({
      supported: [],
      unsupported: [],
    });
  });
});

describe('the grant types 1.0 removed', () => {
  it('are the password grant and its MFA continuation', () => {
    expect(REMOVED_GRANT_TYPES).toEqual(
      expect.arrayContaining(['password', MFA_OTP_GRANT_TYPE, 'mfa_otp']),
    );
    for (const g of REMOVED_GRANT_TYPES) {
      expect(SUPPORTED_GRANT_TYPES as readonly string[]).not.toContain(g);
      expect(CLIENT_GRANT_TYPES).not.toContain(g);
    }
  });

  it('are left out of a stored list, which keeps its order', () => {
    expect(
      withoutRemovedGrantTypes([
        'password',
        'authorization_code',
        MFA_OTP_GRANT_TYPE,
        'refresh_token',
      ]),
    ).toEqual(['authorization_code', 'refresh_token']);
    expect(withoutRemovedGrantTypes(['password'])).toEqual([]);
  });
});
