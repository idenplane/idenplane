import { act, renderHook } from '@testing-library/react';
import { useEffect } from 'react';
import { expect, it, vi } from 'vitest';
import { refreshSession } from '../../api/client';
import { AuthProvider, useAuthContext } from '../../context/AuthContext';
import { sessionRenewalTime, useAdminSessionRefresh } from '../useAdminSessionRefresh';

vi.mock('../../api/client', () => ({ refreshSession: vi.fn() }));

it.each([
  'malformed',
  `header.${btoa('{}')}.signature`,
  `header.${btoa(JSON.stringify({ iat: 2, exp: 1 }))}.signature`,
])('does not schedule renewal without usable timestamps', (token) => {
  expect(sessionRenewalTime(token)).toBeUndefined();
});

it('renews after half-life when the administrator interacts and keeps the new bearer', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const start = Date.now() / 1000;
  const token = `header.${btoa(JSON.stringify({ iat: start, exp: start + 3600 }))}.signature`;
  vi.mocked(refreshSession).mockResolvedValue('renewed-token');
  const { result, unmount } = renderHook(() => {
    const { token: current, setToken } = useAuthContext();
    useEffect(() => setToken(token), [setToken]);
    useAdminSessionRefresh();
    return current;
  }, { wrapper: AuthProvider });

  try {
    await act(() => vi.advanceTimersByTimeAsync(31 * 60_000));
    expect(refreshSession).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown')); });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(result.current).toBe('renewed-token');
  } finally {
    unmount();
    visibility.mockRestore();
    vi.useRealTimers();
  }
});
