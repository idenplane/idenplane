/**
 * One startup operation per IdenplaneClient, shared by the plugin, `AuthProvider`, the
 * router guard and every composable.
 *
 * Bug #438-4: every component that called useAuth() triggered its own
 * client.init(). IdenplaneClient.init() coalesces concurrent calls, but each
 * component still went through the full async path, so later-mounted
 * components flickered through a loading state. A module-level WeakMap maps
 * each client to its single startup promise.
 */

import type { IdenplaneClient } from 'idenplane-sdk';

export interface InitRecord {
  promise: Promise<boolean>;
  settled: boolean;
}

const initRecords = new WeakMap<IdenplaneClient, InitRecord>();

/** The init record of `client`, if `init()` was started through this module. */
export function getInitRecord(client: IdenplaneClient): InitRecord | undefined {
  return initRecords.get(client);
}

/** Handle a sign-in redirect or restore an existing session, once per client. */
export function getOrStartInit(client: IdenplaneClient): Promise<boolean> {
  const existing = initRecords.get(client);
  if (existing) return existing.promise;

  const record: InitRecord = {
    promise: Promise.resolve(false), // placeholder, replaced below
    settled: false,
  };
  const startup = async () => {
    const params = typeof window !== 'undefined' ? new URL(window.location.href).searchParams : undefined;
    if (params?.has('state') && (params.has('code') || params.has('error'))) {
      try {
        // The SDK reports OAuth errors through onError and returns false.
        if (await client.handleCallback()) return true;
      } catch {
        // Restore any existing session if the callback exchange fails.
      }
    }
    return client.init();
  };
  record.promise = startup().then(
    (result) => {
      record.settled = true;
      return result;
    },
    (err: unknown) => {
      // Let a later caller retry instead of caching the failure forever.
      initRecords.delete(client);
      throw err;
    },
  );
  initRecords.set(client, record);
  return record.promise;
}
