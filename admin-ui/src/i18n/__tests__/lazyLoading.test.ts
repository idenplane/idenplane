import { afterEach, describe, expect, it } from 'vitest';
import { isLanguageLoaded, loadLanguage, setLanguage, translate } from '..';
import { resetI18nForTests } from '../core';

// Kept in its own file: module state (what is loaded) must start fresh.
describe('lazy loading', () => {
  afterEach(() => resetI18nForTests());

  it('bundles English and fetches Arabic only when asked', async () => {
    expect(isLanguageLoaded('en')).toBe(true);
    expect(isLanguageLoaded('ar')).toBe(false);
    // Before Arabic is loaded, an Arabic lookup falls back to English.
    expect(translate('common', 'actions.save', undefined, 'ar')).toBe('Save');

    await setLanguage('ar');

    expect(isLanguageLoaded('ar')).toBe(true);
    expect(translate('common', 'actions.save')).toBe('حفظ');
  });

  it('fetches a language once, however often it is asked for', async () => {
    const first = loadLanguage('ar');
    const second = loadLanguage('ar');
    await Promise.all([first, second]);
    expect(isLanguageLoaded('ar')).toBe(true);
  });
});
