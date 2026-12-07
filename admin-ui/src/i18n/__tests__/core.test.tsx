import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  detectLanguage,
  getLanguage,
  initI18n,
  loadLanguage,
  setLanguage,
  translate,
  translateRich,
} from '..';
import { STORAGE_KEY, resetI18nForTests } from '../core';

beforeAll(() => loadLanguage('ar'));
afterEach(() => {
  resetI18nForTests();
  vi.restoreAllMocks();
});

describe('translate', () => {
  it('returns the English source by default', () => {
    expect(getLanguage()).toBe('en');
    expect(translate('layout', 'header.logout')).toBe('Logout');
  });

  it('interpolates {{name}} placeholders', () => {
    expect(translate('dashboard', 'stats.title', { realm: 'acme' })).toBe('Stats for acme');
    expect(translate('dashboard', 'stats.title', { realm: 'acme' }, 'ar')).toBe('إحصاءات acme');
  });

  it('leaves a placeholder without a value as it is', () => {
    expect(translate('dashboard', 'stats.title')).toBe('Stats for {{realm}}');
  });

  it('reads shared words from the common namespace with the common: prefix', () => {
    expect(translate('dashboard', 'common:actions.cancel')).toBe('Cancel');
    expect(translate('dashboard', 'common:actions.cancel', undefined, 'ar')).toBe('إلغاء');
  });

  it('shows namespace:key for a key missing at runtime', () => {
    // @ts-expect-error -- an unknown key is a type error; this checks the runtime fallback.
    expect(translate('layout', 'no.such.key')).toBe('layout:no.such.key');
  });
});

describe('plural forms', () => {
  it('uses one/other in English', () => {
    expect(translate('common', 'items', { count: 1 })).toBe('1 item');
    expect(translate('common', 'items', { count: 0 })).toBe('0 items');
    expect(translate('common', 'items', { count: 5 })).toBe('5 items');
  });

  it('uses all six Arabic forms (zero, one, two, few, many, other)', () => {
    const ar = (count: number) => translate('common', 'items', { count }, 'ar');
    expect(ar(0)).toBe('لا عناصر'); // zero
    expect(ar(1)).toBe('عنصر واحد'); // one
    expect(ar(2)).toBe('عنصران'); // two
    expect(ar(3)).toBe('3 عناصر'); // few: 3–10
    expect(ar(10)).toBe('10 عناصر');
    expect(ar(11)).toBe('11 عنصرًا'); // many: 11–99
    expect(ar(99)).toBe('99 عنصرًا');
    expect(ar(100)).toBe('100 عنصر'); // other
    expect(ar(103)).toBe('103 عناصر'); // few again (x03–x10)
  });

  it('follows Intl.PluralRules for Arabic', () => {
    expect(new Intl.PluralRules('ar').resolvedOptions().pluralCategories.sort()).toEqual(
      ['few', 'many', 'one', 'other', 'two', 'zero'],
    );
  });
});

describe('rich text', () => {
  it('maps <tag>…</tag> to render functions and {{name}} to nodes', () => {
    render(
      <p data-testid="rich">
        {translateRich('login', 'demo.message', { b: (chunks) => <strong>{chunks}</strong> })}
      </p>,
    );
    expect(screen.getByTestId('rich')).toHaveTextContent(
      'Credentials are prefilled — just click Sign In. This demo resets hourly.',
    );
    expect(screen.getByText('Sign In').tagName).toBe('STRONG');
  });

  it('accepts React nodes as values', () => {
    render(<p data-testid="rich">{translateRich('layout', 'notFound.message', { path: <code>/x</code> })}</p>);
    expect(screen.getByTestId('rich')).toHaveTextContent('The page /x does not exist.');
    expect(screen.getByText('/x').tagName).toBe('CODE');
  });
});

describe('language choice', () => {
  it('sets <html lang dir>, saves the choice, and switches back', async () => {
    await setLanguage('ar');
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('ar');
    expect(translate('layout', 'header.logout')).toBe('تسجيل الخروج');

    await setLanguage('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('en');
  });

  it('defaults to English for a non-Arabic browser', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'en']);
    expect(detectLanguage()).toBe('en');
  });

  it('defaults to Arabic when the browser language is Arabic', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ar-EG', 'en']);
    expect(detectLanguage()).toBe('ar');
  });

  it('prefers the saved choice over the browser language', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ar-EG']);
    localStorage.setItem(STORAGE_KEY, 'en');
    expect(detectLanguage()).toBe('en');
  });

  it('ignores an unknown saved value', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    localStorage.setItem(STORAGE_KEY, 'xx');
    expect(detectLanguage()).toBe('en');
  });

  it('initI18n applies the detected language before the first render', async () => {
    localStorage.setItem(STORAGE_KEY, 'ar');
    await initI18n();
    expect(getLanguage()).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
  });
});
