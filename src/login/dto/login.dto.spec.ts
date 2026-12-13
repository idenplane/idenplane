import { ValidationPipe } from '@nestjs/common';
import { validateSync } from 'class-validator';
import {
  LoginDto,
  OAuthContextDto,
  PasswordlessCodeDto,
  PasswordlessStartDto,
} from './login.dto.js';
import { VerifyAuthenticationDto } from '../../webauthn/webauthn.dto.js';

describe('PasswordlessCodeDto', () => {
  it('accepts whitespace pasted with a code and rejects letters', () => {
    expect(
      validateSync(
        Object.assign(new PasswordlessCodeDto(), { code: '123 456' }),
      ),
    ).toEqual([]);
    expect(
      validateSync(
        Object.assign(new PasswordlessCodeDto(), { code: '123s456' }),
      ),
    ).not.toEqual([]);
  });
});

describe('hosted OAuth response_mode fields', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const cases = [
    { metatype: LoginDto, body: { username: 'alice', password: 'password' } },
    {
      metatype: PasswordlessStartDto,
      body: { username: 'alice', passwordless: 'code' },
    },
    { metatype: VerifyAuthenticationDto, body: { response: {} } },
    { metatype: OAuthContextDto, body: { _csrf: 'proof' } },
  ];
  it.each(cases)(
    'preserves the response mode in $metatype.name',
    async ({ metatype, body }) => {
      await expect(
        pipe.transform(
          { ...body, response_mode: 'form_post' },
          { type: 'body', metatype },
        ),
      ).resolves.toMatchObject({ response_mode: 'form_post' });
    },
  );
});
