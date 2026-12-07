import { afterEach, describe, expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '../../test/utils';
import LanguageSwitch from '../LanguageSwitch';
import NotFoundPage from '../../pages/NotFoundPage';
import { STORAGE_KEY, resetI18nForTests } from '../../i18n/core';

afterEach(() => resetI18nForTests());

describe('LanguageSwitch', () => {
  it('offers English and Arabic, each in its own language', () => {
    render(<LanguageSwitch />);
    const select = screen.getByLabelText('Language');
    expect(select).toHaveValue('en');
    expect(screen.getByRole('option', { name: 'English' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'العربية' })).toHaveAttribute('lang', 'ar');
  });

  it('switches the page to Arabic and right-to-left without a reload', async () => {
    const user = userEvent.setup();
    render(
      <>
        <LanguageSwitch />
        <NotFoundPage />
      </>,
      { initialUrl: '/console/nowhere' },
    );
    expect(screen.getByRole('heading', { name: 'Page Not Found' })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('dir', 'ltr');

    await user.selectOptions(screen.getByLabelText('Language'), 'ar');

    expect(await screen.findByRole('heading', { name: 'الصفحة غير موجودة' })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
    expect(document.documentElement).toHaveAttribute('lang', 'ar');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('ar');
    // The code-like value keeps its place inside the Arabic sentence.
    expect(screen.getByText('/console/nowhere').tagName).toBe('CODE');

    await user.selectOptions(screen.getByLabelText('اللغة'), 'en');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('dir', 'ltr'));
    expect(screen.getByRole('heading', { name: 'Page Not Found' })).toBeInTheDocument();
  });
});
