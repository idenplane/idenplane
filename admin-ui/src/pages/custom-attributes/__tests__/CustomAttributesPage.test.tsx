import { it, expect } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import CustomAttributesPage from '../CustomAttributesPage';

it('loads the immutable name, claim and order and can clear the mapping', async () => {
  const url = '/admin/realms/:name/custom-attributes';
  const row = {
    id: 'a1',
    name: 'team',
    displayName: 'Team',
    mapToOidcClaim: 'team_name',
    sortOrder: 4,
    type: 'text',
    required: false,
    showOnRegistration: false,
    showOnProfile: true,
  };
  let saved: unknown;
  server.use(
    http.get(url, () => HttpResponse.json([row])),
    http.put(url + '/a1', async ({ request }) => {
      saved = await request.json();
      return HttpResponse.json(row);
    }),
  );
  render(<CustomAttributesPage />, {
    initialUrl: '/console/realms/test-realm/custom-attributes',
    routePattern: '/console/realms/:name/custom-attributes',
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('Name')).toHaveAttribute('readonly');
  const claim = screen.getByLabelText('OIDC claim name');
  expect(claim).toHaveValue('team_name');
  fireEvent.change(claim, { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Sort order'), {
    target: { value: '2' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(saved).toMatchObject({
      mapToOidcClaim: null,
      sortOrder: 2,
      name: 'team',
    }),
  );
  await screen.findByText('Custom attribute updated.');
});
