import { emailDomain } from './email-domain.util';

describe('emailDomain', () => {
  it.each([
    ['jdoe@corp.test', 'corp.test'],
    ['JDoe@Corp.TEST', 'corp.test'],
    // a quoted local part may contain '@': the mail goes to evil.test
    ['"a@corp.test@"@evil.test', 'evil.test'],
    ['a@b@corp.test', 'corp.test'],
  ])('%s -> %s', (email, domain) => {
    expect(emailDomain(email)).toBe(domain);
  });

  it.each(['no-at-sign', 'trailing@', 'trailing@  '])(
    'is undefined for %p',
    (email) => {
      expect(emailDomain(email)).toBeUndefined();
    },
  );
});
