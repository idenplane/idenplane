import { describe, expect, it, vi } from 'vitest';
import { useMutation } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { fireEvent, render, screen, waitFor } from '../../test/utils';
import { server } from '../../test/mocks/server';
import apiClient, { ADMIN_MFA_EVENT, FORBIDDEN_EVENT } from '../../api/client';
import { getErrorMessage } from '../../utils/getErrorMessage';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useActionMutation } from '../useActionMutation';

function Action({ mutationFn, local = false }: { mutationFn: () => Promise<unknown>; local?: boolean }) {
  const action = useActionMutation({
    mutationFn,
    ...(local ? { feedback: 'local' as const } : { success: ['common', 'status.saved'] as const }),
  });
  return (
    <button onClick={() => {
      action.mutate();
      action.mutate();
      void action.mutateAsync().catch(() => {});
    }}>
      {action.status}
    </button>
  );
}

function Raw({ local = false, inline = false }: { local?: boolean; inline?: boolean }) {
  const action = useMutation({
    mutationFn: async () => { throw new Error('secret-value'); },
    meta: local ? { feedback: 'local' } : undefined,
  });
  return <>
    <button onClick={() => action.mutate()}>{action.status}</button>
    {inline && action.isError && <p role="alert">{getErrorMessage(action.error, 'Inline failure')}</p>}
  </>;
}

describe('useActionMutation', () => {
  it('shares a synchronous lock across both trigger methods and releases it after failure', async () => {
    const write = vi.fn().mockRejectedValueOnce({ code: 'ERR_NETWORK' }).mockResolvedValue('secret-value');
    render(<Action mutationFn={write} />);
    fireEvent.click(screen.getByText('idle'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/check your connection/i);
    expect(write).toHaveBeenCalledOnce();
    fireEvent.click(await screen.findByText('error'));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved');
    expect(write).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('secret-value')).not.toBeInTheDocument();
  });

  it('leaves a raw mutation to its own page until it is moved', async () => {
    // A page not yet moved shows its own message. A notice as well would say it twice.
    const view = render(<Raw />);
    fireEvent.click(screen.getByText('idle'));
    await screen.findByText('error');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/secret-value/)).not.toBeInTheDocument();
    view.unmount();
    render(<Raw local />);
    fireEvent.click(screen.getByText('idle'));
    await screen.findByText('error');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('avoids duplicating an existing inline error during migration', async () => {
    render(<Raw inline />);
    fireEvent.click(screen.getByText('idle'));
    expect(await screen.findByText('Inline failure')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });

  it('lets a confirmation own a rejected promise even during adoption', async () => {
    function Delete() {
      const action = useActionMutation({
        success: ['users', 'detail.deleted'],
        mutationFn: async () => { throw new Error('secret-value'); },
      });
      return <ConfirmDialog open title="Delete" message="Confirm?" onConfirm={() => action.mutateAsync()} />;
    }
    render(<Delete />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const failure = await screen.findByRole('alert');
    expect(screen.getByRole('alertdialog')).toContainElement(failure);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });

  it('keeps both local outcomes out of notices', async () => {
    const write = vi.fn().mockRejectedValueOnce({ response: { status: 409 } }).mockResolvedValue('secret-value');
    render(<Action local mutationFn={write} />);
    fireEvent.click(screen.getByText('idle'));
    fireEvent.click(await screen.findByText('error'));
    await screen.findByText('success');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it.each(['ordinary', 'local', 'mfa'])('routes a %s 403 to one owner', async (kind) => {
    const refused = vi.fn();
    const mfa = vi.fn();
    window.addEventListener(FORBIDDEN_EVENT, refused);
    window.addEventListener(ADMIN_MFA_EVENT, mfa);
    try {
      server.use(http.post('/admin/write', () => HttpResponse.json({
        code: kind === 'mfa' ? 'admin_mfa_step_up_required' : undefined,
        message: 'private-data',
      }, { status: 403 })));
      render(<Action local={kind === 'local'} mutationFn={() => apiClient.post('/write')} />);
      fireEvent.click(screen.getByText('idle'));
      await screen.findByText('error');
      await waitFor(() => expect(screen.queryAllByRole('alert')).toHaveLength(kind === 'ordinary' ? 1 : 0));
      expect(screen.queryByText(/private-data/)).not.toBeInTheDocument();
      expect(mfa).toHaveBeenCalledTimes(kind === 'mfa' ? 1 : 0);
      expect(refused).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FORBIDDEN_EVENT, refused);
      window.removeEventListener(ADMIN_MFA_EVENT, mfa);
    }
  });
});
