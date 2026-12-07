import { getLanguage } from '../i18n/core';
import { formatDuration as formatUnitDuration } from '../i18n/format';

/**
 * A duration in seconds in its largest whole unit, through `Intl` in the
 * console's language: `45s`, `5m`, `2h`, `3d` in English (narrow units),
 * `5 د`, `3 أيام` in Arabic (short units: the narrow ones are single letters).
 */
export function formatDuration(seconds: number): string {
  return formatUnitDuration(seconds, getLanguage() === 'en' ? 'narrow' : 'short');
}
