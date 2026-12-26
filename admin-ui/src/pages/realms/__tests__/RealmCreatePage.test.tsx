import { describe, it, expect } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import RealmCreatePage from '../RealmCreatePage';
import RealmListPage from '../RealmListPage';

function renderCreate() {
  return render(
    <Routes>
      <Route path="/console/realms/create" element={<RealmCreatePage />} />
      <Route path="/console/realms" element={<RealmListPage />} />
    </Routes>,
    { initialUrl: '/console/realms/create' },
  );
}

describe('RealmCreatePage', () => {
  it('locks duplicate submissions and announces creation after leaving the page', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    server.use(
      http.post('/admin/realms', async () => {
        calls++;
        await gate;
        return HttpResponse.json({ name: 'acme' }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderCreate();
    await user.type(screen.getByLabelText('Name'), 'acme');
    const submit = screen.getByRole('button', { name: 'Create Realm' });
    try {
      fireEvent.submit(submit.closest('form')!);
      fireEvent.submit(submit.closest('form')!);
      await waitFor(() => expect(submit).toBeDisabled());
      expect(submit).toHaveAttribute('aria-busy', 'true');
    } finally {
      release();
    }
    expect(
      await screen.findByRole('heading', { name: 'Realms' }),
    ).toBeVisible();
    expect(screen.getByText('Realm created.')).toBeVisible();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(calls).toBe(1);
  });

  it('focuses the first rejected field and preserves the entered values', async () => {
    server.use(
      http.post('/admin/realms', () =>
        HttpResponse.json(
          {
            message: 'Realm name is reserved',
            fieldErrors: { name: ['required'] },
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderCreate();
    const name = screen.getByLabelText('Name');
    await user.type(name, 'acme');
    await user.click(screen.getByRole('button', { name: 'Create Realm' }));
    expect(await screen.findByText('Realm name is reserved')).toBeVisible();
    expect(name).toHaveFocus();
    expect(name).toHaveAccessibleDescription('This field is required');
    expect(name).toHaveValue('acme');
  });
});
