import { normalizeApiError } from '../api/errors';

// Legacy pages call this adapter in an onError callback or render an inline
// banner. Remember the identity only, never retain an Axios response.
const inline = new WeakSet<object>();

export function markInlineFeedback(error: unknown) {
  if (typeof error === 'object' && error !== null) inline.add(error);
}

export function hasInlineFeedback(error: unknown): boolean {
  return typeof error === 'object' && error !== null && inline.has(error);
}

export function getErrorMessage(error: unknown, fallback?: string): string {
  markInlineFeedback(error);
  return normalizeApiError(error, { fallback }).message;
}
