import {
  DEFAULT_REGISTRATION_RATE_LIMIT,
  registrationRateLimit,
} from './registration-rate-limit.js';

describe('registrationRateLimit', () => {
  it('is 20 per minute unless CLIENT_REGISTRATION_RATE_LIMIT says otherwise', () => {
    expect(DEFAULT_REGISTRATION_RATE_LIMIT).toBe(20);
    expect(registrationRateLimit({})).toBe(20);
    expect(registrationRateLimit({ CLIENT_REGISTRATION_RATE_LIMIT: '5' })).toBe(
      5,
    );
  });

  it.each(['0', '-3', 'many', ''])('ignores %j', (value) => {
    expect(
      registrationRateLimit({ CLIENT_REGISTRATION_RATE_LIMIT: value }),
    ).toBe(20);
  });
});
