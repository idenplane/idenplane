import { CORS_EXPOSED_HEADERS } from './cors-headers.js';

describe('CORS_EXPOSED_HEADERS', () => {
  it('lets a browser read the DPoP nonce and challenge', () => {
    expect(CORS_EXPOSED_HEADERS).toEqual(
      expect.arrayContaining(['DPoP-Nonce', 'WWW-Authenticate']),
    );
  });

  it('lets a browser read a deprecation and its link (RFC 9745)', () => {
    expect(CORS_EXPOSED_HEADERS).toEqual(
      expect.arrayContaining(['Deprecation', 'Link']),
    );
  });
});
