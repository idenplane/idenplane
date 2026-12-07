import { describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/mocks/server';
import { getUsers } from '../users';
import { getUserConsentHistory } from '../consent';
import { getPendingRegistrations } from '../registration';
import { getUpgradeAudit, getUpgradeHistory } from '../upgrade';

// The admin API pages with first/max (0.32.0); the console sends only those,
// never the deprecated page/limit, skip/take or limit aliases.

/** Answers `path` with `body` and returns the query of the last request. */
function capture(path: string, body: unknown) {
  const seen: { query?: URLSearchParams } = {};
  server.use(
    http.get(path, ({ request }) => {
      seen.query = new URL(request.url).searchParams;
      return HttpResponse.json(body);
    }),
  );
  return seen;
}

const DEPRECATED = ['page', 'limit', 'skip', 'take', 'offset'];

function expectOnlyCanonical(query: URLSearchParams | undefined) {
  expect(query).toBeDefined();
  for (const name of DEPRECATED) expect(query!.has(name)).toBe(false);
}

describe('admin API pagination', () => {
  it('getUsers sends page 3 of 20 as first=40&max=20', async () => {
    const seen = capture('*/admin/realms/:realm/users', { users: [], total: 0 });
    await getUsers('acme', 3, 20, { search: 'ann' });
    expectOnlyCanonical(seen.query);
    expect(seen.query!.get('first')).toBe('40');
    expect(seen.query!.get('max')).toBe('20');
    expect(seen.query!.get('search')).toBe('ann');
  });

  it('getUsers defaults to the first 20', async () => {
    const seen = capture('*/admin/realms/:realm/users', { users: [], total: 0 });
    await getUsers('acme');
    expect(seen.query!.get('first')).toBe('0');
    expect(seen.query!.get('max')).toBe('20');
  });

  it('getUserConsentHistory sends first/max', async () => {
    const seen = capture('*/admin/realms/:realm/users/:id/consents/history', {
      history: [],
      total: 0,
      page: 2,
      pageSize: 10,
    });
    await getUserConsentHistory('acme', 'u1', 2, 10);
    expectOnlyCanonical(seen.query);
    expect(seen.query!.get('first')).toBe('10');
    expect(seen.query!.get('max')).toBe('10');
  });

  it('getPendingRegistrations sends first/max', async () => {
    const seen = capture('*/realms/:realm/registration/pending', {
      users: [],
      total: 0,
    });
    await getPendingRegistrations('acme', 40, 20);
    expectOnlyCanonical(seen.query);
    expect(seen.query!.get('first')).toBe('40');
    expect(seen.query!.get('max')).toBe('20');
  });

  it('getUpgradeHistory and getUpgradeAudit send max', async () => {
    const history = capture('*/admin/upgrade/history', []);
    await getUpgradeHistory(20);
    expectOnlyCanonical(history.query);
    expect(history.query!.get('max')).toBe('20');

    const audit = capture('*/admin/upgrade/audit', { entries: [], total: 0 });
    await getUpgradeAudit(100);
    expectOnlyCanonical(audit.query);
    expect(audit.query!.get('max')).toBe('100');
  });
});
