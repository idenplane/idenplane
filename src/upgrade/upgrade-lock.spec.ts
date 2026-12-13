import pg from 'pg';
import { acquireUpgradeLock } from './upgrade-lock.js';

jest.mock('pg', () => ({ Client: jest.fn() }));

describe('acquireUpgradeLock', () => {
  const client = {
    connect: jest.fn(),
    query: jest.fn(),
    end: jest.fn(),
    on: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(pg.Client).mockReturnValue(client as never);
    client.connect.mockResolvedValue(undefined);
    client.end.mockResolvedValue(undefined);
  });

  it('pins the advisory lock to a transaction and aborts if the connection is lost', async () => {
    client.query.mockResolvedValue({ rows: [{ locked: true }] });
    const lock = await acquireUpgradeLock();
    expect(lock).not.toBeNull();
    expect(client.query).toHaveBeenNthCalledWith(1, 'BEGIN');
    expect(client.query).toHaveBeenCalledWith(
      'SELECT pg_try_advisory_xact_lock($1) AS locked',
      [expect.any(Number)],
    );
    expect(lock?.signal.aborted).toBe(false);
    const onError = client.on.mock.calls.find(
      ([event]) => event === 'error',
    )?.[1];
    onError(new Error('connection lost'));
    expect(lock?.signal.aborted).toBe(true);
    await lock?.release();
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('closes the connection when an upgrade is already running', async () => {
    client.query.mockResolvedValue({ rows: [{ locked: false }] });
    await expect(acquireUpgradeLock()).resolves.toBeNull();
    expect(client.end).toHaveBeenCalledTimes(1);
  });
});
