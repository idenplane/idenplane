import { BadRequestException } from '@nestjs/common';
import { MAX_ATTRIBUTE_FILTERS, parseAttributeQuery } from './user-search.js';

describe('parseAttributeQuery', () => {
  it('reads space-separated key:value pairs', () => {
    expect(parseAttributeQuery('department:sales  country:DE')).toEqual([
      { key: 'department', value: 'sales' },
      { key: 'country', value: 'DE' },
    ]);
  });

  it('keeps colons in a value and reads quoted values with spaces', () => {
    expect(
      parseAttributeQuery('site:https://example.com team:"Platform Ops"'),
    ).toEqual([
      { key: 'site', value: 'https://example.com' },
      { key: 'team', value: 'Platform Ops' },
    ]);
  });

  it('is empty without a query', () => {
    expect(parseAttributeQuery(undefined)).toEqual([]);
    expect(parseAttributeQuery('   ')).toEqual([]);
  });

  it('refuses anything that is not a key:value pair', () => {
    for (const q of ['sales', 'department:', 'a:"b', ':value', 'k:""']) {
      expect(() => parseAttributeQuery(q)).toThrow(BadRequestException);
    }
  });

  it(`takes at most ${MAX_ATTRIBUTE_FILTERS} pairs`, () => {
    const q = Array.from(
      { length: MAX_ATTRIBUTE_FILTERS + 1 },
      (_, i) => `k${i}:v`,
    ).join(' ');
    expect(() => parseAttributeQuery(q)).toThrow(/at most/);
  });
});
