import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateProtocolMapperDto,
  UpdateProtocolMapperDto,
} from './protocol-mapper.dto.js';
import { PROTOCOL_MAPPER_TYPES } from '../../scopes/protocol-mapper.executor.js';

describe('Protocol mapper requests', () => {
  const body = { name: 'role names', mapperType: 'oidc-role-list-mapper' };
  const errors = (input: object, update = false) =>
    validate(
      plainToInstance(
        update ? UpdateProtocolMapperDto : CreateProtocolMapperDto,
        input,
      ),
      { whitelist: true, forbidNonWhitelisted: true },
    );

  it.each(PROTOCOL_MAPPER_TYPES)(
    'accepts %s by either type field',
    async (mapperType) => {
      await expect(errors({ ...body, mapperType })).resolves.toEqual([]);
      await expect(
        errors({ name: 'm', protocolMapper: mapperType }),
      ).resolves.toEqual([]);
    },
  );

  it('requires name and type only on create', async () => {
    await expect(errors({ name: 'm' })).resolves.toHaveLength(1);
    await expect(errors({ mapperType: body.mapperType })).resolves.toHaveLength(
      1,
    );
    await expect(errors({ name: 'm' }, true)).resolves.toEqual([]);
    await expect(
      errors({ config: { 'claim.name': 'role_names' } }, true),
    ).resolves.toEqual([]);
  });

  it.each([
    { name: ' ' },
    { name: null },
    { mapperType: 'unknown' },
    { protocolMapper: 'unknown' },
    { config: [] },
    { config: null },
    { config: 'not an object' },
  ])('refuses %j on both routes', async (invalid) => {
    await expect(errors({ ...body, ...invalid })).resolves.not.toHaveLength(0);
    await expect(errors(invalid, true)).resolves.not.toHaveLength(0);
  });
});
