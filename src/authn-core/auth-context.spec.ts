import { amrForFactor, amrOfSecondFactor, amrWithOtp } from './auth-context.js';

describe('auth context methods (RFC 8176)', () => {
  it.each([
    ['totp', 'otp'],
    ['recovery', 'otp'],
    ['email', 'otp'],
    ['sms', 'sms'],
    ['webauthn', 'hwk'],
    [undefined, 'otp'],
  ])('records %s as %s', (factor, amr) => {
    expect(amrOfSecondFactor(factor)).toBe(amr);
  });

  it('adds the second factor to the first', () => {
    expect(amrForFactor(['pwd'], 'webauthn')).toEqual(['pwd', 'hwk']);
    expect(amrForFactor(undefined, 'email')).toEqual(['pwd', 'otp']);
    expect(amrWithOtp(['pwd'])).toEqual(['pwd', 'otp']);
  });
});
