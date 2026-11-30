import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateApiKeyDto } from './create-api-key.dto.js';
import { UpdateApiKeyDto } from './update-api-key.dto.js';
import { UpdateServiceAccountDto } from './update-service-account.dto.js';
import { isIpRange } from '../api-key-access.js';

// Configured as in main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

const check = (metatype: new () => object, body: unknown) =>
  pipe.transform(body, { type: 'body', metatype });

/** The validation messages of a refused body. */
async function refusal(
  metatype: new () => object,
  body: unknown,
): Promise<string[]> {
  try {
    await check(metatype, body);
  } catch (err) {
    expect(err).toBeInstanceOf(BadRequestException);
    return (err as BadRequestException).getResponse()[
      'message' as never
    ] as string[];
  }
  throw new Error('the body was accepted');
}

describe('isIpRange', () => {
  it.each([
    '10.0.0.1',
    '10.0.0.0/8',
    '0.0.0.0/0',
    '192.168.1.0/24',
    '2001:db8::/32',
    '::1',
    '::ffff:10.0.0.1',
    ' 10.0.0.0/8 ',
  ])('accepts %p', (value) => {
    expect(isIpRange(value)).toBe(true);
  });

  it.each([
    '',
    'nonsense',
    '10.0.0',
    '256.0.0.1',
    '10.0.0.0/33',
    '10.0.0.0/',
    '10.0.0.0/8/8',
    '10.0.0.0/-1',
    '10.0.0.0/ab',
    '2001:db8::/129',
    'fe80::1%eth0',
    '*',
    42,
    null,
  ])('refuses %p', (value) => {
    expect(isIpRange(value)).toBe(false);
  });
});

describe('API key DTOs', () => {
  const restrictions = {
    scopes: ['orders:read'],
    expiresAt: '2027-01-01',
    rateLimitPerMinute: 60,
    maxRequestsPerDay: 1000,
    maxRequestsPerMonth: 20000,
    requireIpRestriction: true,
    allowedIpRanges: ['10.0.0.0/8', '2001:db8::/32', '203.0.113.7'],
  };

  it('accepts every restriction the admin console sends when creating a key', async () => {
    await expect(
      check(CreateApiKeyDto, { name: 'prod', ...restrictions }),
    ).resolves.toMatchObject(restrictions);
  });

  it('accepts the same restrictions, and nulls, when changing a key', async () => {
    await expect(check(UpdateApiKeyDto, restrictions)).resolves.toMatchObject(
      restrictions,
    );
    await expect(
      check(UpdateApiKeyDto, {
        expiresAt: null,
        rateLimitPerMinute: null,
        allowedIpRanges: null,
      }),
    ).resolves.toBeDefined();
  });

  it.each([CreateApiKeyDto, UpdateApiKeyDto])(
    '%p refuses an invalid range with 400, naming its position',
    async (metatype) => {
      const messages = await refusal(metatype, {
        allowedIpRanges: ['10.0.0.0/8', '10.0.0.0/33', 'office'],
      });
      const text = messages.join(' ');
      expect(text).toContain('allowedIpRanges[1], allowedIpRanges[2]:');
      expect(text).not.toContain('allowedIpRanges[0]');
      // The input is not echoed: no reflected value, no internal address.
      expect(text).not.toContain('office');
      expect(text).not.toMatch(/10\.0\.0\.0/);
    },
  );

  it('refuses a field it does not know, such as allowedIps', async () => {
    // What the admin console sent before 0.18.0: the field has never
    // existed in the API, so the request was refused.
    const messages = await refusal(CreateApiKeyDto, {
      allowedIps: ['10.0.0.0/8'],
    });
    expect(messages).toContain('property allowedIps should not exist');
  });

  it('a service account has no IP ranges: its update refuses allowedIps', async () => {
    const messages = await refusal(UpdateServiceAccountDto, {
      name: 'svc',
      allowedIps: [],
    });
    expect(messages).toContain('property allowedIps should not exist');
  });

  it('refuses a rate limit or quota below 1', async () => {
    await refusal(UpdateApiKeyDto, { rateLimitPerMinute: 0 });
    await refusal(CreateApiKeyDto, { maxRequestsPerDay: -5 });
  });
});
