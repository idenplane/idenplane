import { expect, it, vi } from 'vitest';
import apiClient from '../client';
import { deleteRealmRole } from '../roles';

it.each(['ops#old', 'ops?old', 'ops/old'])('encodes the entire role name %s', async (role) => {
  const remove = vi.spyOn(apiClient, 'delete').mockResolvedValue({});
  try {
    await deleteRealmRole('test-realm', role);
    expect(remove).toHaveBeenCalledWith(`/realms/test-realm/roles/${encodeURIComponent(role)}`);
  } finally {
    remove.mockRestore();
  }
});
