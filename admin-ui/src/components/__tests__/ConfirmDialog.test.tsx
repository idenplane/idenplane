import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConfirmDialog from '../ConfirmDialog';

const defaultProps = {
  isOpen: true,
  title: 'Delete item',
  message: 'Are you sure you want to delete this item?',
  onConfirm: vi.fn(),
  onCancel: vi.fn(),
};

describe('ConfirmDialog', () => {
  it('locks every dismissal path and ignores duplicate confirms until the promise resolves', async () => {
    const request = Promise.withResolvers<void>();
    const onConfirm = vi.fn(() => request.promise);
    const onClose = vi.fn();
    const { container } = render(<ConfirmDialog {...defaultProps} onConfirm={onConfirm} onClose={onClose} />);
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(cancel).toBeDisabled();
    expect(screen.getByRole('alertdialog')).toHaveFocus();
    fireEvent.click(confirm);
    fireEvent.click(cancel);
    fireEvent.click(container.querySelector('[aria-hidden=true]')!);
    await userEvent.keyboard('{Escape}{Tab}');
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalledOnce();
    await act(async () => request.resolve());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows a safe error inside the dialog, allows retry and clears it on reopening', async () => {
    const onConfirm = vi.fn().mockRejectedValue({ response: { status: 503 } });
    const onClose = vi.fn();
    const dialog = <ConfirmDialog {...defaultProps} onConfirm={onConfirm} onClose={onClose} />;
    const { rerender } = render(dialog);
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const panel = within(screen.getByRole('alertdialog'));
    expect(await panel.findByRole('alert')).toHaveTextContent(/server returned an error/i);
    expect(panel.getByRole('button', { name: 'Confirm' })).toBeEnabled();
    expect(panel.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
    rerender(<ConfirmDialog {...defaultProps} isOpen={false} />);
    rerender(dialog);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders nothing when isOpen is false', () => {
    render(<ConfirmDialog {...defaultProps} isOpen={false} />);
    expect(screen.queryByText('Delete item')).not.toBeInTheDocument();
  });

  it('renders title and message when open', () => {
    render(<ConfirmDialog {...defaultProps} />);
    expect(screen.getByText('Delete item')).toBeInTheDocument();
    expect(screen.getByText('Are you sure you want to delete this item?')).toBeInTheDocument();
  });

  it('renders Confirm and Cancel buttons', () => {
    render(<ConfirmDialog {...defaultProps} />);
    expect(screen.getByRole('button', { name: /confirm/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
  });

  it('calls onConfirm when the Confirm button is clicked', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ConfirmDialog {...defaultProps} onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: /confirm/i }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('calls onCancel when the Cancel button is clicked', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<ConfirmDialog {...defaultProps} onCancel={onCancel} />);
    await user.click(screen.getByRole('button', { name: /cancel/i }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('calls onCancel when the backdrop overlay is clicked', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const { container } = render(<ConfirmDialog {...defaultProps} onCancel={onCancel} />);
    // The first fixed div is the semi-transparent backdrop
    const backdrop = container.querySelector('.fixed.inset-0.bg-black\\/50') as HTMLElement;
    expect(backdrop).toBeInTheDocument();
    await user.click(backdrop);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('displays custom title and message props', () => {
    render(
      <ConfirmDialog
        {...defaultProps}
        title="Remove user"
        message="This will permanently remove the user."
      />,
    );
    expect(screen.getByText('Remove user')).toBeInTheDocument();
    expect(screen.getByText('This will permanently remove the user.')).toBeInTheDocument();
  });
});
