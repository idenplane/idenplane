import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import UserCreatePage from '../UserCreatePage';

function renderPage(realm = 'test-realm') {
  return render(
    <Routes>
      <Route path="/console/realms/:name/users/create" element={<UserCreatePage />} />
      <Route path="/console/realms/:name/users" element={<h1>Users</h1>} />
    </Routes>,
    { initialUrl: `/console/realms/${realm}/users/create` },
  );
}

describe('UserCreatePage', () => {
  it('renders the page heading and realm name', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: /create user/i })).toBeInTheDocument();
    expect(screen.getByText(/test-realm/)).toBeInTheDocument();
  });

  it('renders all required form fields', () => {
    renderPage();
    expect(screen.getByLabelText(/^username$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^first name$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^last name$/i)).toBeInTheDocument();
    // Password is a PasswordInput; find by id attribute since no placeholder is set
    expect(document.getElementById('password')).toBeInTheDocument();
    expect(screen.getByLabelText(/^enabled$/i)).toBeInTheDocument();
  });

  it('the Enabled checkbox is checked by default', () => {
    renderPage();
    expect(screen.getByLabelText(/^enabled$/i)).toBeChecked();
  });

  it('renders the Create User submit button', () => {
    renderPage();
    expect(screen.getByRole('button', { name: /^create user$/i })).toBeInTheDocument();
  });

  it('renders the Cancel button', () => {
    renderPage();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
  });

  it('allows typing into the username field', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText(/^username$/i), 'newuser');
    expect(screen.getByLabelText(/^username$/i)).toHaveValue('newuser');
  });

  it('keeps the creation notice visible after leaving the form', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/^username$/i), 'newuser');
    // Find the password input by its id
    const passwordInput = document.getElementById('password') as HTMLInputElement;
    await user.type(passwordInput, 'secret123');
    await user.click(screen.getByRole('button', { name: /^create user$/i }));

    expect(await screen.findByRole('heading', { name: 'Users' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('User created.');
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument();
    expect(screen.queryByText(/secret123/)).not.toBeInTheDocument();
  });

  it('shows an error message when the API returns an error', async () => {
    server.use(
      http.post('/admin/realms/:name/users', () =>
        HttpResponse.json({ message: 'Username already taken' }, { status: 409 }),
      ),
    );

    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/^username$/i), 'taken');
    const passwordInput = document.getElementById('password') as HTMLInputElement;
    await user.type(passwordInput, 'pass');
    await user.click(screen.getByRole('button', { name: /^create user$/i }));

    expect(await screen.findByText(/username already taken/i)).toBeInTheDocument();
  });

  it('keeps field values and focuses the first invalid field with all its errors', async () => {
    server.use(http.post('/admin/realms/:name/users', () =>
      HttpResponse.json({ message: [
        'username must be longer than or equal to 2 characters',
        'username must not contain HTML tags or angle brackets',
        'password must be longer than or equal to 8 characters',
      ] }, { status: 400 }),
    ));
    renderPage();
    const username = screen.getByLabelText('Username');
    const password = screen.getByLabelText('Password');
    fireEvent.change(username, { target: { value: 'x' } });
    fireEvent.change(password, { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create User' }));
    await waitFor(() => expect(username).toHaveFocus());
    expect(username).toHaveValue('x');
    expect(username).toHaveAccessibleDescription(/2 characters.*angle brackets/i);
    expect(password).toHaveAccessibleDescription(/8 characters/i);
    expect(password).toHaveValue('short');
    expect(await screen.findByRole('alert')).toHaveTextContent(/check the values/i);
  });

  it('shows busy immediately and only submits once for double click and Enter', async () => {
    const request = Promise.withResolvers<void>();
    const submitted = vi.fn();
    server.use(
      http.post('/admin/realms/:name/users', async () => {
        submitted();
        await request.promise;
        return HttpResponse.json({}, { status: 201 });
      }),
    );

    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/^username$/i), 'slowuser');
    const passwordInput = document.getElementById('password') as HTMLInputElement;
    await user.type(passwordInput, 'pass');
    try {
      await user.dblClick(screen.getByRole('button', { name: /^create user$/i }));
      fireEvent.submit(passwordInput.form!);
      const button = await screen.findByRole('button', { name: /creating/i });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-busy', 'true');
      await waitFor(() => expect(submitted).toHaveBeenCalledOnce());
    } finally {
      request.resolve();
    }
    expect(await screen.findByRole('status', {}, { timeout: 5000 })).toHaveTextContent('User created.');
    expect(submitted).toHaveBeenCalledOnce();
  });

  it('can toggle the Enabled checkbox off', async () => {
    const user = userEvent.setup();
    renderPage();
    const checkbox = screen.getByLabelText(/^enabled$/i);
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();
  });
});
