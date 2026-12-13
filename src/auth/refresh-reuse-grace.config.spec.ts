import { refreshReuseGraceSeconds } from './refresh-reuse-grace.config.js';

describe('REFRESH_TOKEN_REUSE_GRACE_SECONDS', () => {
  const key = 'REFRESH_TOKEN_REUSE_GRACE_SECONDS';

  it('defaults to ten seconds', () => {
    expect(refreshReuseGraceSeconds({})).toBe(10);
  });

  it.each(['0', '60'])('accepts the limit %s', (value) => {
    expect(refreshReuseGraceSeconds({ [key]: value })).toBe(Number(value));
  });

  it.each(['61', '-1', '5.5', '', 'ten'])('rejects %j', (value) => {
    expect(() => refreshReuseGraceSeconds({ [key]: value })).toThrow(key);
  });
});
