import { readCredentialsPayload } from './realm-credentials.js';

describe('readCredentialsPayload', () => {
  const users = new Set(['alice', 'bob']);

  it('reads passwords and authenticators of the file’s users', () => {
    const { users: out, problems } = readCredentialsPayload(
      {
        users: [
          {
            username: 'alice',
            password: {
              hash: '$argon2id$v=19$m=65536,t=3,p=4$abc$def',
              algorithm: 'argon2',
              changedAt: '2026-11-01T10:00:00.000Z',
              changeRequired: true,
            },
            totp: {
              secret: 'jbsw y3dp ehpk 3pxp',
              algorithm: 'SHA256',
              digits: 8,
              period: 60,
            },
          },
          {
            username: 'bob',
            password: { hash: '$2b$10$x', algorithm: 'bcrypt' },
          },
        ],
      },
      users,
    );
    expect(problems).toEqual([]);
    expect(out).toEqual([
      {
        username: 'alice',
        password: {
          hash: '$argon2id$v=19$m=65536,t=3,p=4$abc$def',
          algorithm: 'argon2',
          changedAt: '2026-11-01T10:00:00.000Z',
          changeRequired: true,
        },
        totp: {
          secret: 'JBSWY3DPEHPK3PXP',
          algorithm: 'SHA256',
          digits: 8,
          period: 60,
        },
      },
      { username: 'bob', password: { hash: '$2b$10$x', algorithm: 'bcrypt' } },
    ]);
  });

  it('names every problem with its path', () => {
    const { problems } = readCredentialsPayload(
      {
        users: [
          { username: 'mallory', password: { hash: 'x', algorithm: 'y' } },
          { username: 'alice', extra: 1, password: { hash: '' } },
          { username: 'alice' },
          {
            username: 'bob',
            totp: {
              secret: 'JBSWY3DPEHPK3PXP',
              algorithm: 'MD5',
              digits: 6,
              period: 30,
            },
          },
          'nope',
        ],
      },
      users,
    );
    expect(problems.map((p) => p.path)).toEqual([
      'credentials.users[0].username',
      'credentials.users[1].extra',
      'credentials.users[1].password',
      'credentials.users[2].username',
      'credentials.users[3].totp.algorithm',
      'credentials.users[4]',
    ]);
  });

  it('refuses a payload without users', () => {
    expect(readCredentialsPayload({}, users).problems).toEqual([
      { path: 'credentials', message: 'must hold a users array' },
    ]);
  });

  it('reads email codes as a second factor, a flag with no secret', () => {
    const { users: out, problems } = readCredentialsPayload(
      { users: [{ username: 'alice', emailOtp: true }] },
      users,
    );
    expect(problems).toEqual([]);
    expect(out).toEqual([{ username: 'alice', emailOtp: true }]);
  });

  it('refuses an emailOtp value other than true', () => {
    const { users: out, problems } = readCredentialsPayload(
      { users: [{ username: 'alice', emailOtp: 'yes' }] },
      users,
    );
    expect(problems).toEqual([
      {
        path: 'credentials.users[0].emailOtp',
        message: 'must be true when present',
      },
    ]);
    expect(out[0]?.emailOtp).toBeUndefined();
  });
});
