/**
 * Checks an admin's credentials by signing in for real, the way the login
 * page does (POST /admin/auth/login), without affecting the session of the
 * admin who runs the check:
 *
 * - `credentials: 'omit'`: the current session cookie is not sent, and the
 *   refresh cookie the sign-in sets is not stored;
 * - the access token the test sign-in returns is revoked at once
 *   (POST /admin/auth/logout with that token only).
 *
 * A failure of any kind (wrong password, locked account, server unreachable)
 * is reported as a failure.
 */
export type TestSignInResult =
  | { ok: true; mfa: boolean }
  | { ok: false; message: string };

export async function testAdminSignIn(username: string, password: string): Promise<TestSignInResult> {
  let res: Response;
  try {
    res = await fetch('/admin/auth/login', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    return { ok: false, message: 'The server could not be reached. Check that Idenplane is running, then try again.' };
  }
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    mfa_required?: boolean;
    message?: string | string[];
  };
  if (res.ok && body.mfa_required) {
    // The password was accepted; the second step is not part of this test.
    return { ok: true, mfa: true };
  }
  if (res.ok && body.access_token) {
    await fetch('/admin/auth/logout', {
      method: 'POST',
      credentials: 'omit',
      headers: { Authorization: `Bearer ${body.access_token}` },
    }).catch(() => undefined);
    return { ok: true, mfa: false };
  }
  if (res.status === 401) return { ok: false, message: 'Sign-in failed: the username or password is wrong.' };
  if (res.status === 429) return { ok: false, message: 'Too many attempts: wait a moment, then try again.' };
  const detail = Array.isArray(body.message) ? body.message.join(', ') : body.message;
  return { ok: false, message: `Sign-in failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}.` };
}
