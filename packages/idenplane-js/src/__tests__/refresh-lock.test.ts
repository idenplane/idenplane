import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRefreshLock } from '../refresh-lock.js';

afterEach(() => vi.unstubAllGlobals());

describe('refresh lock without Web Locks', () => {
  it('waits for and holds a storage transaction until refresh finishes', async () => {
    const reads: Array<{ onsuccess?: () => void }> = [];
    const transaction = {
      objectStore: () => ({
        get() {
          const read: { onsuccess?: () => void } = {};
          reads.push(read);
          return read;
        },
      }),
      oncomplete: () => {},
    };
    const db = { transaction: vi.fn(() => transaction), close: vi.fn() };
    const openRequest = { result: db, onsuccess: () => {} };
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('indexedDB', { open: () => openRequest });

    let finish!: (value: string) => void;
    const refresh = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const pending = withRefreshLock(refresh);
    openRequest.onsuccess();
    await Promise.resolve();
    expect(db.transaction).toHaveBeenCalledWith('lock', 'readwrite');
    expect(refresh).not.toHaveBeenCalled();

    // The first read runs after IndexedDB grants the exclusive transaction.
    reads.shift()!.onsuccess!();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
    reads.shift()!.onsuccess!();
    expect(reads).toHaveLength(1);
    expect(db.close).not.toHaveBeenCalled();

    finish('rotated');
    await new Promise((resolve) => setTimeout(resolve, 0));
    reads.shift()!.onsuccess!();
    expect(reads).toHaveLength(0);
    transaction.oncomplete();
    await expect(pending).resolves.toBe('rotated');
    expect(db.close).toHaveBeenCalledOnce();
  });
});
