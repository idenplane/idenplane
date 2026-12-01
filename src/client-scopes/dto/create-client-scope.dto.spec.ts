import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateClientScopeDto } from './create-client-scope.dto.js';
import {
  DEFAULT_SCOPES,
  OPTIONAL_SCOPES,
} from '../../scopes/scope-seed.service.js';

const errorsFor = async (name: unknown) =>
  (await validate(plainToInstance(CreateClientScopeDto, { name }))).flatMap(
    (e) => Object.values(e.constraints ?? {}),
  );

describe('CreateClientScopeDto name', () => {
  it.each([
    ...[...DEFAULT_SCOPES, ...OPTIONAL_SCOPES].map((s) => s.name),
    'offline_access',
    'web-origins',
    'organization',
    'role_list',
    'microprofile-jwt',
    'orders:read',
    'api://x/read',
    'https://api.example.com/orders.read',
    'orders.*',
    'a',
    'x'.repeat(255),
  ])('accepts %p', async (name) => {
    expect(await errorsFor(name)).toEqual([]);
  });

  it.each([
    '<script>x</script>',
    '"><img src=x>',
    "orders'read",
    'orders read',
    'orders\tread',
    'orders&read',
    'ordérs',
    '',
    'x'.repeat(256),
  ])('refuses %p without repeating it', async (name) => {
    const errors = await errorsFor(name);
    expect(errors).toEqual([
      'name may contain only letters, digits and : . _ - / * (1 to 255 characters)',
    ]);
  });

  it('refuses a name that is not a string', async () => {
    expect((await errorsFor(42)).length).toBeGreaterThan(0);
  });
});
