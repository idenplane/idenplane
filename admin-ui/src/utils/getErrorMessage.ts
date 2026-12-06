import type { AxiosError } from 'axios';
import { translate } from '../i18n/core';

/**
 * The API's error message (sent in English), else the error's own message,
 * else `fallback` (by default a translated "An error occurred").
 */
export function getErrorMessage(error: unknown, fallback = translate('common', 'errors.generic')): string {
  if (error && typeof error === 'object' && 'response' in error) {
    const axiosError = error as AxiosError<{ message?: string | string[] }>;
    const msg = axiosError.response?.data?.message;
    if (Array.isArray(msg)) return msg[0] || fallback;
    if (typeof msg === 'string') return msg;
  }
  if (error instanceof Error) return error.message;
  return fallback;
}
