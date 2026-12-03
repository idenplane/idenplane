import { isClientBaseUrl } from './client-base-url.js';

describe('isClientBaseUrl', () => {
  it.each([
    'https://app.example.com',
    'https://app.example.com/home?x=1',
    'http://localhost:8080/',
  ])('accepts %s', (url) => expect(isClientBaseUrl(url)).toBe(true));

  it.each([
    'javascript:alert(1)',
    'data:text/html,hi',
    '/relative/path',
    'ftp://files.example.com',
    'https://user:pw@app.example.com',
    '',
    `https://example.com/${'a'.repeat(2048)}`,
  ])('refuses %s', (url) => expect(isClientBaseUrl(url)).toBe(false));

  it('refuses a non-string', () => {
    expect(isClientBaseUrl(42)).toBe(false);
    expect(isClientBaseUrl(null)).toBe(false);
  });
});
