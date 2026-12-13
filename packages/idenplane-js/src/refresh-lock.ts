const LOCK_NAME = 'idenplane:token-refresh';

/** Serialize writes to the shared token slots across tabs. */
export async function withRefreshLock<T>(refresh: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(LOCK_NAME, refresh);
  }
  if (typeof indexedDB === 'undefined') {
    throw new Error('Idenplane: shared token refresh requires Web Locks or IndexedDB');
  }

  // A read-write IndexedDB transaction excludes other tabs and releases the
  // lock automatically if this tab closes. A localStorage read followed by a
  // write would let two tabs claim the same lock.
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(LOCK_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('lock');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('lock', 'readwrite');
      const store = transaction.objectStore('lock');
      let pending = true;
      let result: T;
      let failed = false;
      let failure: unknown;
      transaction.onabort = () => reject(transaction.error ?? new Error('Refresh lock was aborted'));
      transaction.oncomplete = () => failed ? reject(failure) : resolve(result);

      // Keep a request queued while the token endpoint is in flight. The
      // first request runs only after the transaction acquires the lock.
      const keepAlive = () => {
        store.get(LOCK_NAME).onsuccess = () => {
          if (pending) keepAlive();
        };
      };
      store.get(LOCK_NAME).onsuccess = () => {
        keepAlive();
        Promise.resolve().then(refresh).then(
          (tokens) => { result = tokens; pending = false; },
          (err: unknown) => { failed = true; failure = err; pending = false; },
        );
      };
    });
  } finally {
    db.close();
  }
}
