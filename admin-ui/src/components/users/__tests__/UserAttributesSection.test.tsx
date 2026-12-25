import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { mockMe, SignedIn } from '../../../test/signedIn';
import UserAttributesSection from '../UserAttributesSection';

const realm = '/admin/realms/acme';
const path = realm + '/users/u1/attributes';
const section = <UserAttributesSection realmName="acme" userId="u1" />;
const definitions = [
  {
    id: 'a',
    name: 'department',
    displayName: 'Department',
    type: 'text',
    required: true,
  },
  { id: 'b', name: 'level', displayName: 'Level', type: 'number' },
  {
    id: 'c',
    name: 'staff',
    displayName: 'Staff',
    type: 'boolean',
    showOnProfile: false,
  },
  {
    id: 'd',
    name: 'office',
    displayName: 'Office',
    type: 'select',
    options: ['Cairo', 'Paris'],
  },
  {
    id: 'e',
    name: 'teams',
    displayName: 'Teams',
    type: 'multi-select',
    options: ['Sales', 'IT', 'HR'],
  },
  { id: 'f', name: 'extension', displayName: 'Extension', type: 'text' },
];
const values = ['Support', '1.2', 'YES', 'Cairo', 'IT, HR'].map((value, i) => ({
  ...definitions[i],
  attributeId: definitions[i].id,
  value,
}));
function mockAttributes() {
  server.use(
    http.get(realm + '/custom-attributes', () =>
      HttpResponse.json(definitions),
    ),
    http.get(path, () => HttpResponse.json(values)),
  );
}

describe('User attributes', () => {
  it('reads rows in definition order and sends only edited values as strings', async () => {
    mockAttributes();
    const save = vi.fn();
    const hold = Promise.withResolvers<void>();
    server.use(
      http.put(path, async ({ request }) => {
        const body = (await request.json()) as {
          attributes: Record<string, string>;
        };
        save(body);
        await hold.promise;
        return HttpResponse.json(
          values.map((row) => ({
            ...row,
            value: body.attributes[row.name] ?? row.value,
          })),
        );
      }),
    );
    const user = userEvent.setup();
    render(section);
    const department = await screen.findByLabelText(/Department/);
    expect(department).toHaveValue('Support');
    expect(department).toHaveAttribute('aria-required', 'true');
    expect(screen.getByLabelText('Staff')).toHaveValue('true');
    expect(screen.getByLabelText('Teams')).toHaveValue(['IT', 'HR']);
    expect(screen.getByLabelText('Extension')).toHaveValue('');
    const submit = screen.getByRole('button', { name: 'Save attributes' });
    expect(submit).toBeDisabled();
    await user.clear(department);
    await user.click(submit);
    expect(department).toHaveFocus();
    expect(department).toHaveAccessibleDescription(/required/i);
    expect(save).not.toHaveBeenCalled();
    await user.type(department, 'Support');
    await user.clear(screen.getByLabelText('Level'));
    await user.type(screen.getByLabelText('Level'), '0');
    await user.selectOptions(screen.getByLabelText('Staff'), 'false');
    await user.selectOptions(screen.getByLabelText('Office'), 'Paris');
    await user.deselectOptions(screen.getByLabelText('Teams'), 'HR');
    await user.selectOptions(screen.getByLabelText('Teams'), 'Sales');
    try {
      await user.dblClick(submit);
      await waitFor(() => expect(save).toHaveBeenCalledOnce());
      expect(submit).toHaveAttribute('aria-busy', 'true');
      expect(save).toHaveBeenCalledWith({
        attributes: {
          level: '0',
          staff: 'false',
          office: 'Paris',
          teams: 'Sales,IT',
        },
      });
    } finally {
      hold.resolve();
    }
    expect(
      await screen.findByText('Custom attributes saved.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Office')).toHaveValue('Paris');
    expect(submit).toBeDisabled();
  });

  it('keeps edits on a refused save and associates the first server field error', async () => {
    mockAttributes();
    server.use(
      http.put(path, () =>
        HttpResponse.json(
          {
            message: 'This extension is reserved',
            fieldErrors: { 'attributes.extension': ['invalid'] },
          },
          { status: 400 },
        ),
      ),
    );
    render(section);
    const extension = await screen.findByLabelText('Extension');
    await userEvent.type(extension, '234');
    await userEvent.click(
      screen.getByRole('button', { name: 'Save attributes' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This extension is reserved',
    );
    expect(extension).toHaveValue('234');
    expect(extension).toHaveAccessibleDescription('Enter a valid value.');
    expect(extension).toHaveFocus();
  });

  it('retries a failed read and shows an existing selection no longer offered without resubmitting it', async () => {
    mockAttributes();
    server.use(
      http.get(path, () => new HttpResponse(null, { status: 503 }), {
        once: true,
      }),
      http.get(path, () =>
        HttpResponse.json([{ ...values[3], value: 'Rome' }]),
      ),
    );
    render(section);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /load this user’s attributes/,
    );
    expect(screen.queryByLabelText('Office')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const office = await screen.findByLabelText('Office');
    expect(office).toHaveValue('Rome');
    expect(within(office).getByRole('option', { name: 'Rome' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Save attributes' }),
    ).toBeDisabled();
  });

  it('does not make a values request without definitions', async () => {
    const read = vi.fn();
    server.use(
      http.get(realm + '/custom-attributes', () => HttpResponse.json([])),
      http.get(path, read),
    );
    render(section);
    expect(
      await screen.findByText(/no custom attributes defined/i),
    ).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps values visible and disables editing for a read-only admin', async () => {
    mockAttributes();
    mockMe({ roles: ['view-only'] });
    render(<SignedIn>{section}</SignedIn>);
    const department = await screen.findByLabelText(/Department/);
    await waitFor(() => expect(department).toBeDisabled());
    expect(
      screen.queryByRole('button', { name: 'Save attributes' }),
    ).not.toBeInTheDocument();
  });
});
