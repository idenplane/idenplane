import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import apiClient, { setCredentials, clearCredentials } from '../api/client';
import { useAuthContext } from '../context/AuthContext';

export function useAuth() {
  const navigate = useNavigate();
  const { apiKey, token, setToken, clearAuth } = useAuthContext();

  const isAuthenticated = apiKey !== null || token !== null;

  const clearAuthState = useCallback(() => {
    clearAuth();
    clearCredentials();
  }, [clearAuth]);

  /** Keeps a token the server issued (sign-in, step-up, enrolment). */
  const keepToken = useCallback(
    (next: string) => {
      setCredentials({ token: next });
      setToken(next);
    },
    [setToken],
  );

  const logout = useCallback(async () => {
    try {
      await apiClient.post('/auth/logout');
    } catch {
      // Best-effort: clear locally even if server call fails.
    }
    clearAuthState();
    navigate('/console/login');
  }, [clearAuthState, navigate]);

  const { bootstrapped } = useAuthContext();

  return {
    isAuthenticated,
    bootstrapped,
    keepToken,
    logout,
    clearAuthState,
  };
}
