import { generateState } from './pkce.js';

const LOCK_NAME = 'idenplane:token-refresh';
const LOCK_WAIT_MS = 15_000;
const LOCK_HOLD_MS = 15_000;
const LEASE_POLL_MS = 250;

interface Lease {
  owner: string;
  expiresAt: number;
}

/** Serialize refreshes across tabs when browser coordination is available. */
export async function withRefreshLock<T>(refresh: () => Promise<T>): Promise<T> {
  let operation: Promise<T> | undefined;
  const start = () => {
    operation ??= Promise.resolve().then(refresh);
    return operation;
  };

  try {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (locks) {
      await withWebLock(locks, start);
    } else if (typeof indexedDB !== 'undefined') {
      await withStorageLease(start);
    }
  } catch {
    // A denied or unavailable lock must not prevent token refresh.
  }

  // Once a refresh starts, preserve its result, including token endpoint failures.
  return start();
}

async function withWebLock(
  locks: LockManager,
  start: () => Promise<unknown>,
): Promise<void> {
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), LOCK_WAIT_MS);
  try {
    await locks.request(LOCK_NAME, { signal: waiting.signal }, async () => {
      clearTimeout(timer);
      if (!waiting.signal.aborted) await holdWhilePending(start());
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Let other tabs proceed after the hold limit while the original request settles. */
function holdWhilePending(operation: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, LOCK_HOLD_MS);
    const settled = () => {
      clearTimeout(timer);
      resolve();
    };
    void operation.then(settled, settled);
  });
}

function openLeaseDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LOCK_NAME, 1);
    let abandoned = false;
    const abandon = () => {
      abandoned = true;
      clearTimeout(timer);
      reject(new Error('Refresh lock storage is unavailable'));
    };
    const timer = setTimeout(abandon, LOCK_WAIT_MS);
    request.onupgradeneeded = () => request.result.createObjectStore('lock');
    request.onerror = abandon;
    request.onblocked = abandon;
    request.onsuccess = () => {
      clearTimeout(timer);
      if (abandoned) request.result.close();
      else resolve(request.result);
    };
  });
}

/** Read and update the lease atomically in a short transaction. */
function updateLease(
  db: IDBDatabase,
  change: (lease?: Lease) => Lease | null | undefined,
  timeout: number,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('lock', 'readwrite');
    const store = transaction.objectStore('lock');
    let changed = false;
    const timer = setTimeout(() => {
      try {
        transaction.abort();
      } catch {
        // The transaction may have already committed.
      }
      reject(new Error('Refresh lock storage timed out'));
    }, timeout);
    transaction.onabort = () => {
      clearTimeout(timer);
      reject(transaction.error ?? new Error('Refresh lock storage was aborted'));
    };
    transaction.oncomplete = () => {
      clearTimeout(timer);
      resolve(changed);
    };
    const read = store.get(LOCK_NAME);
    read.onsuccess = () => {
      const next = change(read.result as Lease | undefined);
      if (next === undefined) return;
      changed = true;
      if (next === null) store.delete(LOCK_NAME);
      else store.put(next, LOCK_NAME);
    };
  });
}

async function withStorageLease(start: () => Promise<unknown>): Promise<void> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  const db = await openLeaseDatabase();
  try {
    const owner = generateState();
    while (Date.now() < deadline) {
      let retryAt = deadline;
      const acquired = await updateLease(db, (lease) => {
        const now = Date.now();
        if (now >= deadline) return;
        if (lease && lease.expiresAt > now) {
          // A full polling interval could skip an expiry just before the deadline.
          retryAt = Math.min(deadline, lease.expiresAt, now + LEASE_POLL_MS);
          return;
        }
        return { owner, expiresAt: now + LOCK_HOLD_MS };
      }, deadline - Date.now());
      if (acquired) {
        await holdWhilePending(start());
        // If the lease already expired, a newer owner may have taken it.
        void updateLease(db, (lease) => lease?.owner === owner ? null : undefined, LOCK_WAIT_MS)
          .catch(() => {});
        return;
      }
      const delay = retryAt - Date.now();
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  } finally {
    db.close();
  }
}
