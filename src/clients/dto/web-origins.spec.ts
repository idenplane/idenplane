import { validate } from 'class-validator';
import { CreateClientDto } from './create-client.dto.js';
import { UpdateClientDto } from './update-client.dto.js';

describe('client webOrigins validation', () => {
  it.each([CreateClientDto, UpdateClientDto])(
    '%p accepts bare origins and +',
    async (Dto) => {
      const dto = Object.assign(new Dto(), {
        clientId: 'app',
        webOrigins: ['https://example.com/', 'http://[::1]:3000', '+'],
      });
      expect(
        (await validate(dto)).find((error) => error.property === 'webOrigins'),
      ).toBeUndefined();
    },
  );

  it.each([
    'https://example.com/path',
    'https://example.com/?',
    'https://example.com/#',
    'https://example.com//',
    'https://person@example.com',
    '*',
  ])('refuses %s on create and update', async (value) => {
    for (const Dto of [CreateClientDto, UpdateClientDto]) {
      const dto = Object.assign(new Dto(), {
        clientId: 'app',
        webOrigins: [value],
      });
      expect(
        (await validate(dto)).some((error) => error.property === 'webOrigins'),
      ).toBe(true);
    }
  });
});
