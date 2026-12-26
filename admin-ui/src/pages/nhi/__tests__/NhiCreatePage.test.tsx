import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import NhiCreatePage from '../NhiCreatePage';
import { NHI_IDENTITY_TYPES } from '../labels';

// The server's enum, read from the schema so the two cannot drift apart again
// (the page used to offer BOT, which the server refused with 400).
const schema = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../../prisma/schema.prisma',
  ),
  'utf-8',
);
const serverTypes = /enum NhiIdentityType \{([^}]*)\}/
  .exec(schema)![1]
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

function renderCreate() {
  return render(<NhiCreatePage />, {
    initialUrl: '/console/realms/test-realm/nhi/new',
    routePattern: '/console/realms/:name/nhi/new',
  });
}

describe('NhiCreatePage', () => {
  it("offers exactly the server's identity types", () => {
    expect(serverTypes.length).toBeGreaterThan(0);
    expect([...NHI_IDENTITY_TYPES].sort()).toEqual([...serverTypes].sort());

    renderCreate();
    const options = screen.getAllByRole('option') as HTMLOptionElement[];
    expect(options.map((o) => o.value).sort()).toEqual([...serverTypes].sort());
  });

  it('keeps values and associates inline errors with the first invalid field', async () => {
    server.use(
      http.post('/admin/realms/:name/nhi', () =>
        HttpResponse.json(
          { message: 'Check the name', errors: { name: 'is required' } },
          { status: 400 },
        ),
      ),
    );
    renderCreate();
    const name = screen.getByLabelText('Name *');
    fireEvent.change(name, { target: { value: 'machine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Identity' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Check the name',
    );
    expect(name).toHaveFocus();
    expect(name).toHaveValue('machine');
    expect(name).toHaveAccessibleDescription('This field is required');
  });

  it('creates a service identity with the SERVICE type', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post('/admin/realms/:name/nhi', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: 'nhi-new', ...body }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderCreate();

    expect(
      screen.getByText(/select Activate before it can authenticate/),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name *'), 'billing-service');
    await user.selectOptions(screen.getByLabelText('Identity Type'), 'Service');
    await user.click(screen.getByRole('button', { name: 'Create Identity' }));

    await expect.poll(() => body).toBeDefined();
    expect(body).toMatchObject({
      name: 'billing-service',
      identityType: 'SERVICE',
    });
    expect(body).not.toHaveProperty('lifecycleStatus');
    expect(await screen.findByText('Identity created.')).toBeInTheDocument();
  });
});
