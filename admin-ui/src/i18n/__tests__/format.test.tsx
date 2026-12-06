import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import {
  formatDate,
  formatDateTime,
  formatDuration,
  formatList,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  intlLocale,
  loadLanguage,
  setLanguage,
  useFormat,
  weekdayNames,
} from '..';
import { resetI18nForTests } from '../core';

beforeAll(() => loadLanguage('ar'));
// Unmount first, so going back to English does not update a mounted tree.
afterEach(() => {
  cleanup();
  resetI18nForTests();
});

const date = new Date(Date.UTC(2026, 11, 31, 14, 5));
const utc = { timeZone: 'UTC' } as const;

describe('Intl helpers', () => {
  it('uses Arabic with Latin digits', () => {
    expect(intlLocale('ar')).toBe('ar-u-nu-latn');
    expect(formatNumber(1234567, undefined, 'ar')).toMatch(/^1[,٬]234[,٬]567$/);
    expect(formatNumber(1234567, undefined, 'ar')).not.toMatch(/[٠-٩]/);
    expect(formatPercent(0.25, undefined, 'ar')).toMatch(/25/);
  });

  it('formats English numbers with grouping', () => {
    expect(formatNumber(1234567, undefined, 'en')).toBe('1,234,567');
    expect(formatPercent(0.25, undefined, 'en')).toBe('25%');
  });

  it('formats dates and times in the language, keeping Latin digits', () => {
    expect(formatDate(date, { ...utc, dateStyle: 'long' }, 'en')).toBe('December 31, 2026');
    const ar = formatDate(date, { ...utc, dateStyle: 'long' }, 'ar');
    expect(ar).toContain('ديسمبر');
    expect(ar).toContain('2026');
    expect(formatDateTime(date, { ...utc, timeStyle: 'short' }, 'ar')).toMatch(/2:05/);
    expect(formatDateTime('not a date', undefined, 'en')).toBe('—');
  });

  it('formats relative times', () => {
    const now = date.getTime();
    expect(formatRelativeTime(now - 3 * 60_000, now, 'en')).toBe('3 minutes ago');
    expect(formatRelativeTime(now + 2 * 3_600_000, now, 'en')).toBe('in 2 hours');
    expect(formatRelativeTime(now - 3 * 60_000, now, 'ar')).toMatch(/3 دقائق/);
  });

  it('formats durations, weekdays and lists', () => {
    expect(formatDuration(300, 'long', 'en')).toBe('5 minutes');
    expect(formatDuration(7200, 'long', 'ar')).toBe('ساعتان');
    expect(weekdayNames('short', 'en')).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    expect(weekdayNames('long', 'ar')[0]).toBe('الأحد');
    expect(formatList(['a', 'b', 'c'], 'conjunction', 'en')).toBe('a, b, and c');
    expect(formatList(['a', 'b'], 'conjunction', 'ar')).toBe('a وb');
  });
});

describe('useFormat', () => {
  function Value() {
    const format = useFormat();
    return <span data-testid="value">{format.date(date, { ...utc, month: 'long' })}</span>;
  }

  it('follows a language switch', async () => {
    render(<Value />);
    expect(screen.getByTestId('value')).toHaveTextContent('December');
    await act(() => setLanguage('ar'));
    expect(screen.getByTestId('value')).toHaveTextContent('ديسمبر');
  });
});
