import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateRealmDto } from './update-realm.dto.js';
import { SECRET_PLACEHOLDER } from '../secret-placeholder.js';

describe('UpdateRealmDto CAPTCHA secret placeholder', () => {
  const secretErrors = async (field: string, value: unknown) => {
    const dto = plainToInstance(UpdateRealmDto, { [field]: value });
    return (await validate(dto)).filter((e) => e.property === field);
  };

  it.each(['recaptchaSecretKey', 'hcaptchaSecretKey'])(
    'accepts the exact placeholder for %s (means "unchanged")',
    async (field) => {
      expect(await secretErrors(field, SECRET_PLACEHOLDER)).toHaveLength(0);
    },
  );

  it.each(['recaptchaSecretKey', 'hcaptchaSecretKey'])(
    'refuses %s typed after the placeholder',
    async (field) => {
      const errors = await secretErrors(field, `${SECRET_PLACEHOLDER}abc`);
      expect(errors).toHaveLength(1);
      expect(JSON.stringify(errors[0].constraints)).toContain(
        'hidden-value marker',
      );
    },
  );

  it('accepts a real secret and an empty string (clears it)', async () => {
    expect(await secretErrors('hcaptchaSecretKey', 'real')).toHaveLength(0);
    expect(await secretErrors('hcaptchaSecretKey', '')).toHaveLength(0);
  });
});

/**
 * Regression guard for idenplane#1153.
 *
 * The Registration Settings form always sends `captchaScoreThreshold: 0.5`
 * (a reCAPTCHA v3 score in the range 0–1). The field was wrongly validated as
 * `@IsInt() @Min(0) @Min(1)`, so every realm-settings save returned 400
 * ("must be an integer number" / "must not be less than 1"). It must accept
 * 0–1 floats and reject values outside that range.
 *
 * UpdateRealmDto inherits the field from CreateRealmDto via
 * PartialType(OmitType(...)), and is the DTO the failing endpoint uses.
 */
async function scoreErrors(value: unknown): Promise<number> {
  const dto = plainToInstance(UpdateRealmDto, { captchaScoreThreshold: value });
  const errors = await validate(dto);
  return errors.filter((e) => e.property === 'captchaScoreThreshold').length;
}

describe('UpdateRealmDto captchaScoreThreshold validation', () => {
  it.each([0, 0.1, 0.5, 0.9, 1])(
    'accepts in-range score %p (0.5 is the form default that previously 400ed)',
    async (value) => {
      expect(await scoreErrors(value)).toBe(0);
    },
  );

  it.each([-0.1, 1.5, 2])('rejects out-of-range score %p', async (value) => {
    expect(await scoreErrors(value)).toBeGreaterThan(0);
  });

  it('allows the field to be omitted (it is optional)', async () => {
    const dto = plainToInstance(UpdateRealmDto, {});
    const errors = await validate(dto);
    expect(
      errors.filter((e) => e.property === 'captchaScoreThreshold'),
    ).toHaveLength(0);
  });
});

describe('UpdateRealmDto ssoSessionIdleTimeout', () => {
  const errors = async (value: unknown) => {
    const dto = plainToInstance(UpdateRealmDto, {
      ssoSessionIdleTimeout: value,
    });
    return (await validate(dto)).filter(
      (e) => e.property === 'ssoSessionIdleTimeout',
    );
  };

  it('accepts 0 (off), 60 and more, and leaving it out', async () => {
    expect(await errors(0)).toHaveLength(0);
    expect(await errors(60)).toHaveLength(0);
    expect(await errors(1800)).toHaveLength(0);
    expect(
      (await validate(plainToInstance(UpdateRealmDto, {}))).filter(
        (e) => e.property === 'ssoSessionIdleTimeout',
      ),
    ).toHaveLength(0);
  });

  it.each([1, 59, -1, 1.5, '1800'])('refuses %p', async (value) => {
    expect(await errors(value)).toHaveLength(1);
  });
});

describe('UpdateRealmDto remember-me settings', () => {
  const errors = async (property: string, value: unknown) => {
    const dto = plainToInstance(UpdateRealmDto, { [property]: value });
    return (await validate(dto)).filter((e) => e.property === property);
  };

  it('accepts a lifespan from 0 (off) to a year, and leaving it out', async () => {
    for (const value of [0, 1, 1800, 2592000, 31536000]) {
      expect(
        await errors('ssoSessionMaxLifespanRememberMe', value),
      ).toHaveLength(0);
    }
    expect(
      (await validate(plainToInstance(UpdateRealmDto, {}))).filter((e) =>
        e.property.endsWith('RememberMe'),
      ),
    ).toHaveLength(0);
  });

  it.each([-1, 31536001, 1.5, '2592000'])(
    'refuses %p as the lifespan',
    async (value) => {
      expect(
        await errors('ssoSessionMaxLifespanRememberMe', value),
      ).toHaveLength(1);
    },
  );

  it('accepts an idle timeout of 0 (the realm one) or 60 to a year', async () => {
    for (const value of [0, 60, 86400, 31536000]) {
      expect(
        await errors('ssoSessionIdleTimeoutRememberMe', value),
      ).toHaveLength(0);
    }
  });

  it.each([1, 59, -1, 31536001, 1.5, '86400'])(
    'refuses %p as the idle timeout',
    async (value) => {
      expect(
        await errors('ssoSessionIdleTimeoutRememberMe', value),
      ).toHaveLength(1);
    },
  );
});
