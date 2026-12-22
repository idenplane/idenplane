export const IDENPLANE_URL = (process.env['IDENPLANE_URL'] ?? 'http://localhost:3000').replace(/\/+$/, '');
const IDENPLANE_ADMIN_TOKEN = process.env['IDENPLANE_ADMIN_TOKEN'] ?? 'dev-admin-key';

export async function skipReason(): Promise<string | false> {
  try {
    const res = await fetch(`${IDENPLANE_URL}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok ? false : `Idenplane at ${IDENPLANE_URL} answered /health with ${res.status}`;
  } catch {
    return `no Idenplane instance reachable at ${IDENPLANE_URL} — start one and set IDENPLANE_URL/IDENPLANE_ADMIN_TOKEN`;
  }
}

export async function adminFetch(path: string, init: RequestInit = {}) {
  const res = await fetch(`${IDENPLANE_URL}${path}`, {
    ...init,
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      'x-admin-api-key': IDENPLANE_ADMIN_TOKEN,
      ...init.headers,
    },
  });
  if (!res.ok) {
    throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status}: ${await res.text()}`);
  }
  if (res.status !== 204) return res.json();
}
