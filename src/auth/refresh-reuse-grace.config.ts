/** Seconds for which a rotated refresh token may be retried. */
export function refreshReuseGraceSeconds(env = process.env): number {
  const value = env['REFRESH_TOKEN_REUSE_GRACE_SECONDS'] ?? '10';
  if (!/^\d+$/.test(value) || Number(value) > 60) {
    throw new Error(
      'REFRESH_TOKEN_REUSE_GRACE_SECONDS must be an integer from 0 to 60',
    );
  }
  return Number(value);
}
