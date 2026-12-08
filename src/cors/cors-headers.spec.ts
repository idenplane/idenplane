import { CORS_EXPOSED_HEADERS } from './cors-headers.js';

describe('CORS_EXPOSED_HEADERS', () => {
  it('lets a browser read the DPoP nonce and challenge', () => {
    expect(CORS_EXPOSED_HEADERS).toEqual(
      expect.arrayContaining(['DPoP-Nonce', 'WWW-Authenticate']),
    );
  });

  it('no longer exposes the password grant deprecation headers', () => {
    expect(CORS_EXPOSED_HEADERS).not.toContain('Deprecation');
    expect(CORS_EXPOSED_HEADERS).not.toContain('Link');
  });
});
