import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateUserDto } from './create-user.dto.js';
import { UpdateUserDto } from './update-user.dto.js';

describe('Admin user profile DTOs', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  describe.each([CreateUserDto, UpdateUserDto])('%p', (metatype) => {
    const transform = (profile: Record<string, unknown>) =>
      pipe.transform(
        metatype === CreateUserDto ? { username: 'test-user', ...profile } : profile,
        { type: 'body', metatype },
      );

    it.each([null, ''])('clears email and optional names with %j', async (empty) => {
      await expect(transform({ email: empty, firstName: empty, lastName: empty }))
        .resolves.toMatchObject({ email: null, firstName: null, lastName: null });
    });

    it('preserves omission and rejects a non-empty invalid email', async () => {
      const profile = await transform({});
      expect(profile.email).toBeUndefined();
      await expect(transform({ email: 'invalid email' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
