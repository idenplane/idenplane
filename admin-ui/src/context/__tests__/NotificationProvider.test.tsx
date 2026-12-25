import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '../../test/utils';
import { useNotify } from '../../hooks/useNotify';
import { resetI18nForTests, setLanguage } from '../../i18n/core';

function Notices() {
  const notify = useNotify();
  return (
    <>
      <button onClick={() => notify('success', ['common', 'status.saved'])}>Success</button>
      <button onClick={() => notify('error', ['common', 'errors.generic'])}>Error</button>
      <button onClick={() => notify('info', ['common', 'status.copied'])}>Info</button>
      <button onClick={() => notify('warning', ['common', 'errors.expired'])}>Warning</button>
      <button onClick={() => notify('error', ['common', 'secret-value' as never])}>Unknown key</button>
      <button onClick={() => {
        notify('error', ['common', 'errors.generic']);
        notify('error', ['common', 'errors.network']);
        notify('error', ['common', 'errors.server']);
        notify('info', ['common', 'status.saving']);
        notify('success', ['common', 'status.saved']);
        notify('warning', ['common', 'errors.expired']);
        notify('error', ['common', 'errors.validation']);
      }}>Burst</button>
    </>
  );
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('NotificationProvider', () => {
  it('auto-dismisses polite successes, pauses on focus and leaves assertive errors until keyboard dismissal', () => {
    vi.useFakeTimers();
    render(<Notices />);
    click('Success');
    click('Error');
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive');
    const dismiss = within(status).getByRole('button', { name: 'Dismiss' });
    fireEvent.focus(dismiss);
    act(() => vi.advanceTimersByTime(10000));
    expect(status).toBeInTheDocument();
    fireEvent.blur(dismiss);
    act(() => vi.advanceTimersByTime(10000));
    expect(status).not.toBeInTheDocument();
    const error = screen.getByRole('alert');
    fireEvent.keyDown(within(error).getByRole('button'), { key: 'Escape' });
    expect(error).not.toBeInTheDocument();
  });

  it('deduplicates and limits visible notices without dropping persistent errors', () => {
    render(<Notices />);
    click('Error');
    click('Error');
    click('Info');
    click('Warning');
    click('Success');
    click('Unknown key');
    expect(screen.queryByText(/secret-value/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(3);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByText('Copied')).toBeInTheDocument();
    expect(screen.getByText(/session expired/i)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button'));
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('bounds waiting notices and keeps visible errors through a burst', () => {
    render(<Notices />);
    click('Burst');
    for (const error of screen.getAllByRole('alert')) {
      fireEvent.click(within(error).getByRole('button'));
    }
    expect(screen.queryByText(/saving/i)).not.toBeInTheDocument();
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.getByText(/session expired/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/check the values/i);
  });

  it('consumes the expiry flag once without losing the login return path', () => {
    window.history.replaceState(null, '', '/console/login?returnTo=%2Fconsole%2Fusers&expired=1');
    const view = render(<Notices />);
    expect(screen.getByRole('status')).toHaveTextContent(/session expired/i);
    expect(window.location.search).toBe('?returnTo=%2Fconsole%2Fusers');
    view.unmount();
    render(<Notices />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('uses the Arabic translation and document direction', async () => {
    await setLanguage('ar');
    try {
      const view = render(<Notices />);
      click('Success');
      expect(document.documentElement.dir).toBe('rtl');
      expect(screen.getByRole('status')).toHaveTextContent('تم الحفظ');
      click('إغلاق التنبيه');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      view.unmount();
    } finally {
      resetI18nForTests();
    }
  });
});
