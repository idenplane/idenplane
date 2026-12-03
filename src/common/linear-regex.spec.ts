import {
  compileLinearRegex,
  linearRegexProblem,
  MAX_LINEAR_PATTERN_LENGTH,
} from './linear-regex.js';

const matches = (pattern: string, value: string): boolean => {
  const compiled = compileLinearRegex(pattern);
  if (!compiled.ok) throw new Error(compiled.error);
  return compiled.test(value);
};

describe('linear-regex', () => {
  it('matches the whole value only', () => {
    expect(matches('eng', 'eng')).toBe(true);
    expect(matches('eng', 'engineering')).toBe(false);
    expect(matches('eng', 'xeng')).toBe(false);
    expect(matches('eng.*', 'engineering')).toBe(true);
    expect(matches('^eng.*$', 'engineering')).toBe(true);
  });

  it.each([
    ['a|b|c', ['a', 'b', 'c'], ['', 'ab', 'd']],
    [
      '(sales|support)-[a-z]+',
      ['sales-emea', 'support-x'],
      ['sales-', 'ops-x'],
    ],
    ['(?:ab)+', ['ab', 'abab'], ['', 'aba']],
    ['a?b*c+', ['c', 'abbc', 'ccc'], ['ab', 'aac']],
    ['x{3}', ['xxx'], ['xx', 'xxxx']],
    ['x{2,}', ['xx', 'xxxxx'], ['x']],
    ['x{1,3}y', ['xy', 'xxxy'], ['y', 'xxxxy']],
    ['x{0,2}', ['', 'x', 'xx'], ['xxx']],
    ['\\d{3}-\\d{4}', ['555-1234'], ['55-1234', '555-12a4']],
    ['\\w+@\\w+\\.com', ['me@corp.com'], ['me@corp.org', 'me@corpxcom']],
    ['\\s*\\S+', ['  x', 'x'], ['  ', '']],
    ['[^,]+', ['abc'], ['a,b', '']],
    ['[a-cx-z0-9_-]+', ['ab-9_z'], ['abd']],
    ['[]', [], ['', 'a']],
    ['[^]', ['a', ','], ['', 'ab']],
    ['.', ['a', '😀'], ['\n', '']],
    ['a\\.b\\*', ['a.b*'], ['axb*', 'a.bb']],
    ['\\D\\W', ['a!'], ['1!', 'ab']],
    ['a{,2}', ['a{,2}'], ['aa']], // not a quantifier: literal
    ['caf[ée]', ['café', 'cafe'], ['cafx']],
    ['(a*)*b', ['b', 'aab'], ['aa']],
    ['a+?b', ['ab', 'aab'], ['b']],
  ])('%s', (pattern, yes, no) => {
    for (const value of yes) expect(matches(pattern, value)).toBe(true);
    for (const value of no) expect(matches(pattern, value)).toBe(false);
  });

  it.each([
    ['(a', 'missing ")"'],
    ['a)', 'unmatched ")"'],
    ['[a', 'missing "]"'],
    ['*a', 'nothing to repeat'],
    ['a**', 'nothing to repeat'],
    ['a{2}{3}', 'nothing to repeat'],
    ['^*', 'nothing to repeat'],
    ['a^', '"^" is only accepted at the start'],
    ['a$b', '"$" is only accepted at the end'],
    ['(a)\\1', '"\\1" is not supported'],
    ['\\bword', '"\\b" is not supported'],
    ['(?=a)', 'lookarounds'],
    ['(?<name>a)', 'lookarounds'],
    ['(?i)a', 'lookarounds'],
    ['\\p{L}', '"\\p" is not supported'],
    ['[z-a]', 'out of order'],
    ['a{3,2}', 'out of order'],
    ['a{101}', 'above 100'],
    ['a\\', 'at the end'],
    ['(a{100}){100}', 'too complex'],
    ['x'.repeat(MAX_LINEAR_PATTERN_LENGTH + 1), 'longer than 256'],
  ])('refuses %s', (pattern, message) => {
    expect(linearRegexProblem(pattern)).toContain(message);
  });

  it('accepts what it can run', () => {
    expect(linearRegexProblem('eng-.*')).toBeNull();
    expect(linearRegexProblem('(a+)+b')).toBeNull();
  });

  it('runs patterns that backtrack catastrophically in linear time', () => {
    // Each would take minutes on a backtracking engine (V8's included).
    const value = 'a'.repeat(20_000) + '!';
    for (const pattern of [
      '(a+)+b',
      '(a|aa)*b',
      '(a*)*b',
      'a*a*a*a*a*b',
      '(\\w+\\s?)*x',
    ]) {
      const compiled = compileLinearRegex(pattern);
      expect(compiled.ok).toBe(true);
      if (compiled.ok) expect(compiled.test(value)).toBe(false);
    }
  });
});
