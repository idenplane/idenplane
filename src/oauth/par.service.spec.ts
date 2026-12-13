import {
  PAR_REQUEST_URI_PREFIX,
  PushedAuthorizationService,
  parRequestUriLifespan,
  requiresPushedAuthorizationRequests,
} from './par.service.js';

interface Row {
  id: string;
  tokenHash: string;
  type: string;
  data: unknown;
  expiresAt: Date;
}

/** pending_actions in memory, with the queries the service makes. */
function fakePrisma() {
  const rows = new Map<string, Row>();
  let seq = 0;
  const matches = (row: Row, where: Record<string, any>): boolean =>
    (where.id === undefined || row.id === where.id) &&
    (where.tokenHash === undefined || row.tokenHash === where.tokenHash) &&
    (where.type === undefined ||
      (typeof where.type === 'string'
        ? row.type === where.type
        : (where.type.in as string[]).includes(row.type))) &&
    (where.expiresAt?.gt === undefined || row.expiresAt > where.expiresAt.gt) &&
    (where.expiresAt?.lt === undefined || row.expiresAt < where.expiresAt.lt) &&
    (where.OR === undefined ||
      where.OR.some((clause: Record<string, any>) => matches(row, clause))) &&
    (where.data === undefined ||
      (row.data as Record<string, unknown>)[where.data.path[0]] ===
        where.data.equals);
  const pendingAction = {
    create: jest.fn(async ({ data }: { data: Omit<Row, 'id'> }) => {
      const row = { id: `id-${++seq}`, ...data };
      rows.set(row.tokenHash, row);
      return row;
    }),
    findUnique: jest.fn(
      async ({ where }: { where: { tokenHash: string } }) =>
        rows.get(where.tokenHash) ?? null,
    ),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, any> }) =>
        [...rows.values()].find((row) => matches(row, where)) ?? null,
    ),
    upsert: jest.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: { tokenHash: string };
        create: Omit<Row, 'id'>;
        update: Partial<Row>;
      }) => {
        const existing = rows.get(where.tokenHash);
        if (existing) return Object.assign(existing, update);
        const row = { id: `id-${++seq}`, ...create };
        rows.set(row.tokenHash, row);
        return row;
      },
    ),
    deleteMany: jest.fn(async ({ where }: { where: Record<string, any> }) => {
      let count = 0;
      for (const [key, row] of rows) {
        if (matches(row, where)) {
          rows.delete(key);
          count++;
        }
      }
      return { count };
    }),
  };
  return { rows, prisma: { pendingAction } };
}

describe('PushedAuthorizationService', () => {
  const realm = { id: 'realm-1', parRequestUriLifespan: 60 };
  const params = {
    client_id: 'app',
    redirect_uri: 'https://app.example/cb',
    response_type: 'code',
    scope: 'openid',
    state: 's1',
    code_challenge: 'c'.repeat(43),
    code_challenge_method: 'S256',
  };
  let store: ReturnType<typeof fakePrisma>;
  let service: PushedAuthorizationService;

  beforeEach(() => {
    store = fakePrisma();
    service = new PushedAuthorizationService(store.prisma as never);
  });

  afterEach(() => jest.useRealTimers());

  it('issues a random request_uri URN, storing only its hash', async () => {
    const first = await service.push(realm, 'app', params);
    const second = await service.push(realm, 'app', params);

    expect(first.expires_in).toBe(60);
    expect(first.request_uri.startsWith(PAR_REQUEST_URI_PREFIX)).toBe(true);
    // 32 random bytes, base64url: 43 characters (256 bits).
    expect(first.request_uri.slice(PAR_REQUEST_URI_PREFIX.length)).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    expect(first.request_uri).not.toBe(second.request_uri);
    for (const row of store.rows.values()) {
      expect(row.tokenHash).not.toContain(first.request_uri);
      expect(row.type).toBe('par_request');
    }
  });

  it('gives the pushed parameters back once, to the client that pushed them', async () => {
    const { request_uri } = await service.push(realm, 'app', params);

    expect(await service.consume(realm, 'app', request_uri)).toEqual(params);
    expect(await service.consume(realm, 'app', request_uri)).toBeNull();
  });

  it("refuses another client's request_uri without using it up", async () => {
    const { request_uri } = await service.push(realm, 'app', params);

    expect(await service.consume(realm, 'other', request_uri)).toBeNull();
    expect(await service.consume(realm, 'app', request_uri)).toEqual(params);
  });

  it("refuses another realm's request_uri", async () => {
    const { request_uri } = await service.push(realm, 'app', params);

    expect(
      await service.consume({ id: 'realm-2' }, 'app', request_uri),
    ).toBeNull();
  });

  it('refuses an expired request_uri', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
    const { request_uri } = await service.push(realm, 'app', params);
    jest.setSystemTime(new Date('2027-01-01T00:01:01Z'));

    expect(await service.consume(realm, 'app', request_uri)).toBeNull();
  });

  it('refuses anything that is not a PAR request_uri, without a lookup', async () => {
    expect(
      await service.consume(realm, 'app', 'https://app.example/request.jwt'),
    ).toBeNull();
    expect(store.prisma.pendingAction.findUnique).not.toHaveBeenCalled();
  });

  it('lets one code be issued for exactly the parameters of a used request_uri', async () => {
    const { request_uri } = await service.push(realm, 'app', params);
    expect(await service.hasGrant(realm, params)).toBe(false);
    await service.consume(realm, 'app', request_uri);

    expect(await service.hasGrant(realm, params)).toBe(true);
    expect(
      await service.hasGrant(realm, { ...params, redirect_uri: 'https://x' }),
    ).toBe(false);
    expect(
      await service.redeemGrant(realm, { ...params, state: 'other' }),
    ).toBe(false);
    // Parameters a sign-in path does not carry do not matter.
    expect(
      await service.redeemGrant(realm, { ...params, login_hint: 'bob' }),
    ).toBe(true);
    expect(await service.redeemGrant(realm, params)).toBe(false);
  });

  it('binds the grant to the pushed response mode', async () => {
    const bound = { ...params, response_mode: 'form_post' };
    const { request_uri } = await service.push(realm, 'app', bound);
    await expect(service.consume(realm, 'app', request_uri)).resolves.toEqual(
      bound,
    );
    await expect(service.redeemGrant(realm, params)).resolves.toBe(false);
    await expect(
      service.redeemGrant(realm, { ...bound, response_mode: 'fragment' }),
    ).resolves.toBe(false);
    await expect(service.redeemGrant(realm, bound)).resolves.toBe(true);
  });

  it('binds the grant to the pushed dpop_jkt (RFC 9449 §10)', async () => {
    const jkt = 'k'.repeat(43);
    const bound = { ...params, dpop_jkt: jkt };
    const { request_uri } = await service.push(realm, 'app', bound);
    await service.consume(realm, 'app', request_uri);

    // A sign-in that changed or dropped the key gets no code.
    expect(
      await service.hasGrant(realm, { ...bound, dpop_jkt: 'o'.repeat(43) }),
    ).toBe(false);
    expect(await service.hasGrant(realm, params)).toBe(false);
    expect(await service.redeemGrant(realm, bound)).toBe(true);
  });

  it('requires a grant of the requested kind at code issuance', async () => {
    const pushedAndSigned = { pushed: true, signed: true };
    const signedOnly = { pushed: false, signed: true };
    const plain = await service.push(realm, 'app', params);
    await service.consume(realm, 'app', plain.request_uri);
    expect(await service.redeemGrant(realm, params, pushedAndSigned)).toBe(
      false,
    );

    await service.recordSignedRequestGrant(realm, params);
    expect(await service.signedGrantParams(realm, params, false)).toEqual(
      params,
    );
    expect(
      await service.signedGrantParams(
        realm,
        { ...params, prompt: 'none' },
        false,
      ),
    ).toBeNull();
    expect(await service.redeemGrant(realm, params, pushedAndSigned)).toBe(
      false,
    );
    expect(await service.redeemGrant(realm, params, signedOnly)).toBe(true);

    const signed = await service.push(realm, 'app', params, true);
    await service.consume(realm, 'app', signed.request_uri);
    expect(await service.redeemGrant(realm, params, pushedAndSigned)).toBe(
      true,
    );
    expect(await service.redeemGrant(realm, params, pushedAndSigned)).toBe(
      false,
    );
  });

  it('removes expired requests and grants', async () => {
    await service.cleanupExpired();
    expect(store.prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
      where: {
        type: {
          in: [
            'par_request',
            'par_grant',
            'signed_par_grant',
            'signed_request_grant',
          ],
        },
        expiresAt: { lt: expect.any(Date) },
      },
    });
  });
});

describe('parRequestUriLifespan', () => {
  it.each([
    [undefined, 60],
    [60, 60],
    [120, 120],
    [1, 10],
    [599, 599],
    [600, 599],
    [100000, 599],
  ])('%p seconds is %p', (value, expected) => {
    expect(parRequestUriLifespan({ parRequestUriLifespan: value })).toBe(
      expected,
    );
  });
});

describe('requiresPushedAuthorizationRequests', () => {
  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true],
    [undefined, undefined, false],
  ])('realm %p, client %p: %p', (realmValue, clientValue, expected) => {
    expect(
      requiresPushedAuthorizationRequests(
        { requirePushedAuthorizationRequests: realmValue },
        { requirePushedAuthorizationRequests: clientValue },
      ),
    ).toBe(expected);
  });
});
