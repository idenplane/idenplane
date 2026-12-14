import { useEffect, useRef } from 'react';
import { refreshSession } from '../api/client';
import { useAuthContext } from '../context/AuthContext';

const CHECK_INTERVAL_MS = 60_000;
const ACTIVE_WINDOW_MS = 5 * CHECK_INTERVAL_MS;

/** The JWT's timestamps are used only to schedule a cookie refresh. */
export function sessionRenewalTime(token: string): number | undefined {
  try {
    const { iat, exp } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof iat === 'number' && typeof exp === 'number' && exp > iat) {
      return (iat + (exp - iat) / 2) * 1000;
    }
  } catch {
    // A token without readable timestamps cannot schedule a renewal.
  }
  return undefined;
}

export function useAdminSessionRefresh() {
  const { token, setToken } = useAuthContext();
  const lastActivity = useRef(0);

  useEffect(() => {
    if (!token) return;
    const renewAt = sessionRenewalTime(token);
    if (renewAt === undefined) return;
    if (lastActivity.current === 0) lastActivity.current = Date.now();

    let stopped = false;
    let lastAttempt = 0;

    const check = async () => {
      const now = Date.now();
      if (
        document.visibilityState !== 'visible' ||
        now - lastActivity.current > ACTIVE_WINDOW_MS ||
        now <= renewAt ||
        now - lastAttempt < CHECK_INTERVAL_MS
      ) return;

      lastAttempt = now;
      const renewed = await refreshSession();
      if (!stopped && renewed && renewed !== token) setToken(renewed);
    };

    const activity = () => {
      if (document.visibilityState !== 'visible') return;
      lastActivity.current = Date.now();
      void check();
    };

    const interval = window.setInterval(() => void check(), CHECK_INTERVAL_MS);
    window.addEventListener('keydown', activity);
    window.addEventListener('pointerdown', activity);
    window.addEventListener('scroll', activity, true);
    document.addEventListener('visibilitychange', activity);
    return () => {
      stopped = true;
      window.clearInterval(interval);
      window.removeEventListener('keydown', activity);
      window.removeEventListener('pointerdown', activity);
      window.removeEventListener('scroll', activity, true);
      document.removeEventListener('visibilitychange', activity);
    };
  }, [token, setToken]);
}
