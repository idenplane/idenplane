import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryState } from '../QueryState';

const query = {
  data: undefined, isPending: false, isPlaceholderData: false, isError: false,
  isFetching: false, error: null, refetch: vi.fn(),
};
const failed = { ...query, isError: true, error: Object.assign(new Error(), { response: { status: 503 } }) };

describe('QueryState', () => {
  it('only shows empty after successful loading', () => {
    const { rerender } = render(<QueryState query={{ ...query, isPending: true }} empty="Empty" />);
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i);
    expect(screen.queryByText('Empty')).not.toBeInTheDocument();
    rerender(<QueryState query={{ ...query, data: [] }} empty="Empty">Rows</QueryState>);
    expect(screen.getByText('Empty')).toBeInTheDocument();
    expect(screen.queryByText('Rows')).not.toBeInTheDocument();
  });

  it('shows failure and retries instead of showing empty or missing', async () => {
    render(<QueryState query={failed} notFound="Missing" empty="Empty" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/server returned an error/i);
    expect(screen.queryByText(/empty|missing/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(query.refetch).toHaveBeenCalledOnce();
  });

  it('only shows a detail not-found message for a 404', () => {
    const error = Object.assign(new Error(), { response: { status: 404 } });
    render(<QueryState query={{ ...failed, error }} notFound="Missing">Content</QueryState>);
    expect(screen.getByRole('alert')).toHaveTextContent('Missing');
    expect(screen.queryByText('Content')).not.toBeInTheDocument();
  });

  it('preserves edited fields on a failed refresh and recovery', async () => {
    const content = <input defaultValue="Before" />;
    const { rerender } = render(<QueryState query={{ ...query, data: {} }}>{content}</QueryState>);
    await userEvent.type(screen.getByRole('textbox'), ' edit');
    rerender(<QueryState query={{ ...failed, data: {} }}>{content}</QueryState>);
    expect(screen.getByRole('textbox')).toHaveValue('Before edit');
    expect(screen.getByRole('alert')).toHaveTextContent(/out of date/i);
    rerender(<QueryState query={{ ...query, data: {} }}>{content}</QueryState>);
    expect(screen.getByRole('textbox')).toHaveValue('Before edit');
  });

  it.each([401, 403, 404])('hides stale records after HTTP %i', (status) => {
    const error = Object.assign(new Error(), { response: { status } });
    render(<QueryState query={{ ...failed, error, data: {} }}>Stale record</QueryState>);
    expect(screen.queryByText('Stale record')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('does not report a previous empty page as the new result', () => {
    render(<QueryState query={{ ...query, isPlaceholderData: true, isFetching: true }} empty="Empty" />);
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i);
    expect(screen.queryByText('Empty')).not.toBeInTheDocument();
  });
});
