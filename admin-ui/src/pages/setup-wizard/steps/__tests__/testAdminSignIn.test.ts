import { describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../test/mocks/server';
import { testAdminSignIn } from '../testAdminSignIn';

describe('testAdminSignIn', () => {
  it('signs in for real without the current session, and revokes the test session', async () => {
    const seen: { login?: { body: unknown; cookie: string | null }; logout?: { auth: string | null; cookie: string | null } } = {};
    server.use(
      http.post('/admin/auth/login', async ({ request }) => {
        seen.login = { body: await request.json(), cookie: request.headers.get('cookie') };
        return HttpResponse.json({ access_token: 'test-token' });
      }),
      http.post('/admin/auth/logout', ({ request }) => {
        seen.logout = { auth: request.headers.get('authorization'), cookie: request.headers.get('cookie') };
        return HttpResponse.json({ message: 'Logged out' });
      }),
    );
    document.cookie = 'idenplane_admin_rt=current-session; path=/';
    expect(await testAdminSignIn('admin', 'right')).toEqual({ ok: true, mfa: false });
    expect(seen.login?.body).toEqual({ username: 'admin', password: 'right' });
    expect(seen.login?.cookie ?? '').not.toContain('current-session');
    expect(seen.logout?.auth).toBe('Bearer test-token');
    expect(seen.logout?.cookie ?? '').not.toContain('current-session');
  });

  it('counts an accepted password with a second factor as a success', async () => {
    server.use(http.post('/admin/auth/login', () => HttpResponse.json({ mfa_required: true, mfa_token: 't', methods: ['totp'] })));
    expect(await testAdminSignIn('admin', 'right')).toEqual({ ok: true, mfa: true });
  });

  it('reports a wrong password, a lock-out and an unreachable server as failures', async () => {
    server.use(http.post('/admin/auth/login', () => HttpResponse.json({ message: 'Invalid credentials' }, { status: 401 })));
    expect(await testAdminSignIn('admin', 'wrong')).toEqual({ ok: false, message: 'Sign-in failed: the username or password is wrong.' });
    server.use(http.post('/admin/auth/login', () => HttpResponse.json({}, { status: 429 })));
    expect((await testAdminSignIn('admin', 'x')).ok).toBe(false);
    server.use(http.post('/admin/auth/login', () => HttpResponse.error()));
    const down = await testAdminSignIn('admin', 'x');
    expect(down.ok).toBe(false);
    expect(down).toMatchObject({ message: expect.stringContaining('could not be reached') });
  });
});
