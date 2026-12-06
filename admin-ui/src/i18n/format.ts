/**
 * Dates, times and numbers in the active language, through `Intl`.
 *
 * Arabic uses Latin digits (`ar-u-nu-latn`, see languages.ts). English keeps
 * the browser's English variant (en-GB shows 31/12/2026), as the console did
 * before it had languages.
 *
 * In components use `useFormat()` so the text follows a language switch;
 * the plain functions read the language at call time.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { getLanguage, subscribe } from './core';
import { languageInfo, type Language } from './languages';

export type DateInput = Date | string | number;

/** The `Intl` locale tag for a console language. */
export function intlLocale(lang: Language = getLanguage()): string {
  const tag = languageInfo(lang).intl;
  if (lang === 'en' && typeof navigator !== 'undefined') {
    const browser = navigator.languages?.[0] ?? navigator.language;
    if (browser && /^en(-|$)/i.test(browser)) return browser;
  }
  return tag;
}

function toDate(value: DateInput): Date {
  return value instanceof Date ? value : new Date(value);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions, lang?: Language): string {
  return new Intl.NumberFormat(intlLocale(lang), options).format(value);
}

/** `12%` from 0.12. */
export function formatPercent(fraction: number, options?: Intl.NumberFormatOptions, lang?: Language): string {
  return formatNumber(fraction, { style: 'percent', maximumFractionDigits: 0, ...options }, lang);
}

/** Date and time, like `toLocaleString()` but in the console's language. */
export function formatDateTime(value: DateInput, options?: Intl.DateTimeFormatOptions, lang?: Language): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(intlLocale(lang), options);
}

/** Date only, like `toLocaleDateString()`. */
export function formatDate(value: DateInput, options?: Intl.DateTimeFormatOptions, lang?: Language): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(intlLocale(lang), options);
}

/** Time only, like `toLocaleTimeString()`. */
export function formatTime(value: DateInput, options?: Intl.DateTimeFormatOptions, lang?: Language): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString(intlLocale(lang), options);
}

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
];

/** "3 minutes ago" / "in 2 hours" ("منذ 3 دقائق" / "خلال ساعتين"). */
export function formatRelativeTime(value: DateInput, now: DateInput = Date.now(), lang?: Language): string {
  const seconds = Math.round((toDate(value).getTime() - toDate(now).getTime()) / 1000);
  if (Number.isNaN(seconds)) return '—';
  const [unit, size] = RELATIVE_UNITS.find(([, s]) => Math.abs(seconds) >= s) ?? ['second', 1];
  return new Intl.RelativeTimeFormat(intlLocale(lang), { numeric: 'auto' }).format(
    Math.round(seconds / size),
    unit,
  );
}

/** A duration in seconds as a short unit string: `45 sec`, `5 min`, `2 hr`, `3 days`. */
export function formatDuration(
  seconds: number,
  style: Intl.NumberFormatOptions['unitDisplay'] = 'short',
  lang?: Language,
): string {
  const [unit, size] =
    seconds < 60 ? ['second', 1] : seconds < 3600 ? ['minute', 60] : seconds < 86400 ? ['hour', 3600] : ['day', 86400];
  return formatNumber(Math.floor(seconds / size), { style: 'unit', unit, unitDisplay: style }, lang);
}

/** Weekday names, Sunday first (`getDay()` order). */
export function weekdayNames(width: 'long' | 'short' | 'narrow' = 'short', lang?: Language): string[] {
  const format = new Intl.DateTimeFormat(intlLocale(lang), { weekday: width, timeZone: 'UTC' });
  // 2023-01-01 was a Sunday.
  return Array.from({ length: 7 }, (_, day) => format.format(Date.UTC(2023, 0, 1 + day)));
}

/** "a, b and c" in the active language. */
export function formatList(items: string[], type: Intl.ListFormatType = 'conjunction', lang?: Language): string {
  return new Intl.ListFormat(intlLocale(lang), { style: 'long', type }).format(items);
}

const bind = (lang: Language) => ({
  lang,
  locale: intlLocale(lang),
  number: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(value, options, lang),
  percent: (fraction: number, options?: Intl.NumberFormatOptions) => formatPercent(fraction, options, lang),
  dateTime: (value: DateInput, options?: Intl.DateTimeFormatOptions) => formatDateTime(value, options, lang),
  date: (value: DateInput, options?: Intl.DateTimeFormatOptions) => formatDate(value, options, lang),
  time: (value: DateInput, options?: Intl.DateTimeFormatOptions) => formatTime(value, options, lang),
  relative: (value: DateInput, now?: DateInput) => formatRelativeTime(value, now, lang),
  duration: (seconds: number, style?: Intl.NumberFormatOptions['unitDisplay']) => formatDuration(seconds, style, lang),
  weekdays: (width?: 'long' | 'short' | 'narrow') => weekdayNames(width, lang),
  list: (items: string[], type?: Intl.ListFormatType) => formatList(items, type, lang),
});

export type Formatter = ReturnType<typeof bind>;

/** The formatting helpers bound to the active language (re-renders on a switch). */
export function useFormat(): Formatter {
  const lang = useSyncExternalStore(subscribe, getLanguage, getLanguage);
  return useMemo(() => bind(lang), [lang]);
}
