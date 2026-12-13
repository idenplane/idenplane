import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRefreshLock } from '../refresh-lock.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function deferredRefresh() {
  let finish!: (value: string) => void;
  const refresh = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
  return { refresh, finish: (value: string) => finish(value) };
}

interface Lease {
  owner: string;
  expiresAt: number;
}

function mockLeaseStorage() {
  let lease: Lease | undefined;
  const transaction = vi.fn(() => {
    const tx = {
      oncomplete: () => {},
      objectStore: () => ({
        get() {
          const read = { result: undefined as Lease | undefined, onsuccess: () => {} };
          queueMicrotask(() => {
            read.result = lease;
            read.onsuccess();
            tx.oncomplete();
          });
          return read;
        },
        put: (next: Lease) => { lease = next; },
        delete: () => { lease = undefined; },
      }),
    };
    return tx;
  });
  const close = vi.fn();
  const open = vi.fn(() => {
    const request = { result: { transaction, close }, onsuccess: () => {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  });
  vi.stubGlobal('indexedDB', { open });
  return { transaction, close, getLease: () => lease };
}

describe('refresh coordination', () => {
  it('runs unlocked when Web Locks and IndexedDB are unavailable', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('indexedDB', undefined);
    const refresh = vi.fn(async () => 'tokens');
    await expect(withRefreshLock(refresh)).resolves.toBe('tokens');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('runs unlocked when IndexedDB denies access', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('indexedDB', {
      open() {
        const request = { onerror: () => {} };
        queueMicrotask(() => request.onerror());
        return request;
      },
    });
    await expect(withRefreshLock(async () => 'tokens')).resolves.toBe('tokens');
  });

  it('falls back when opening IndexedDB hangs and closes a late connection', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {});
    const request = { result: { close: vi.fn() }, onsuccess: () => {} };
    vi.stubGlobal('indexedDB', { open: () => request });

    const pending = withRefreshLock(async () => 'tokens');
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(pending).resolves.toBe('tokens');
    request.onsuccess();
    expect(request.result.close).toHaveBeenCalledOnce();
  });

  it('aborts a timed-out Web Locks wait and runs unlocked', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {
      locks: {
        request: (_name: string, { signal }: LockOptions) => new Promise<void>((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        }),
      },
    });
    const refresh = vi.fn(async () => 'tokens');

    const pending = withRefreshLock(refresh);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe('tokens');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('releases a Web Lock after the hold limit while the original refresh settles', async () => {
    vi.useFakeTimers();
    const released = vi.fn();
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, _options: LockOptions, callback: () => Promise<void>) => {
          await callback();
          released();
        },
      },
    });
    const { refresh, finish } = deferredRefresh();

    const pending = withRefreshLock(refresh);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(refresh).toHaveBeenCalledOnce();
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(released).toHaveBeenCalledOnce();

    finish('rotated');
    await expect(pending).resolves.toBe('rotated');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('holds an IndexedDB lease with no open transaction during refresh', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {});
    const { transaction, close, getLease } = mockLeaseStorage();
    const { refresh, finish } = deferredRefresh();

    const pending = withRefreshLock(refresh);
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).toHaveBeenCalledOnce();
    expect(transaction).toHaveBeenCalledExactlyOnceWith('lock', 'readwrite');
    expect(getLease()?.expiresAt).toBeGreaterThan(Date.now());

    finish('rotated');
    await expect(pending).resolves.toBe('rotated');
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(getLease()).toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
  });

  it('lets a waiting tab take over when the IndexedDB lease expires', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {});
    const { getLease } = mockLeaseStorage();
    const first = deferredRefresh();
    const second = deferredRefresh();

    const pendingFirst = withRefreshLock(first.refresh);
    await vi.advanceTimersByTimeAsync(1);
    const originalOwner = getLease()?.owner;
    const pendingSecond = withRefreshLock(second.refresh);

    await vi.advanceTimersByTimeAsync(14_998);
    expect(second.refresh).not.toHaveBeenCalled();
    expect(getLease()?.owner).toBe(originalOwner);

    await vi.advanceTimersByTimeAsync(251);
    expect(second.refresh).toHaveBeenCalledOnce();
    const nextOwner = getLease()?.owner;
    expect(nextOwner).toBeTruthy();
    expect(nextOwner).not.toBe(originalOwner);

    first.finish('first');
    expect(getLease()?.owner).toBe(nextOwner);
    second.finish('second');
    await expect(Promise.all([pendingFirst, pendingSecond])).resolves.toEqual(['first', 'second']);
  });

  it('does not retry a failed token request', async () => {
    vi.stubGlobal('navigator', {});
    mockLeaseStorage();
    const refresh = vi.fn(async () => { throw new Error('invalid_grant'); });
    await expect(withRefreshLock(refresh)).rejects.toThrow('invalid_grant');
    expect(refresh).toHaveBeenCalledOnce();
  });
});
