import { it, expect } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeAuthFlow } from '../../../test/mocks/data';
import AuthFlowEditorPage from '../AuthFlowEditorPage';

const path = '/admin/realms/demo/auth-flows/a';
function open() {
  render(<AuthFlowEditorPage />, {
    initialUrl: '/console/realms/demo/auth-flows/a',
    routePattern: '/console/realms/:name/auth-flows/:flowId',
  });
}
it('validates only saved steps, shows individual problems on HTTP 200 and clears stale results', async () => {
  let valid = false;
  server.use(
    http.post(path + '/validate', () =>
      HttpResponse.json({
        valid,
        errors: valid
          ? []
          : [
              {
                path: 'steps[0].config',
                code: 'bad',
                message: 'Missing provider',
              },
            ],
      }),
    ),
  );
  open();
  const check = await screen.findByRole('button', {
    name: 'Validate saved flow',
  });
  fireEvent.click(check);
  expect(await screen.findByTestId('flow-validation-errors')).toHaveTextContent(
    /Step .*config.*Missing provider/,
  );
  valid = true;
  fireEvent.click(check);
  expect(await screen.findByText('The saved flow is valid.')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Flow name'), {
    target: { value: 'Changed' },
  });
  expect(check).toBeDisabled();
  expect(screen.queryByText('The saved flow is valid.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Authentication flow saved.')).toBeVisible();
  expect(check).toBeEnabled();
});

it('drops incompatible config keys when a step changes type', async () => {
  const flow = makeAuthFlow({
    id: 'a',
    steps: [
      {
        id: 'step',
        type: 'totp',
        order: 1,
        required: true,
        config: { digits: 8 },
      },
    ],
  });
  let body: unknown;
  server.use(
    http.get(path, () => HttpResponse.json(flow)),
    http.put(path, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json(flow);
    }),
  );
  open();
  fireEvent.click(await screen.findByTestId('flow-step-node-step'));
  fireEvent.change(screen.getByLabelText('Type'), {
    target: { value: 'webauthn' },
  });
  expect(screen.getByLabelText('Type')).toHaveValue('totp');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Authentication flow saved.');
  expect(body).toMatchObject({ steps: [{ type: 'webauthn', config: {} }] });
});

it('reports a failed validation request without saving or losing the flow', async () => {
  let calls = 0;
  server.use(
    http.post(path + '/validate', () => {
      calls++;
      return calls === 1
        ? HttpResponse.json(
            { message: 'Flow validation unavailable' },
            { status: 503 },
          )
        : HttpResponse.json({ valid: true, errors: [] });
    }),
  );
  open();
  const check = await screen.findByRole('button', {
    name: 'Validate saved flow',
  });
  fireEvent.click(check);
  expect(await screen.findByText('Flow validation unavailable')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  fireEvent.click(check);
  expect(await screen.findByText('The saved flow is valid.')).toBeVisible();
  expect(screen.queryByText('Flow validation unavailable')).toBeNull();
});

it('keeps the draft and links a rejected name to the server reason', async () => {
  server.use(
    http.put(path, () =>
      HttpResponse.json({ message: 'name must be unique' }, { status: 400 }),
    ),
  );
  open();
  const name = await screen.findByLabelText('Flow name');
  fireEvent.change(name, { target: { value: 'Existing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('name must be unique')).toBeVisible();
  expect(name).toHaveFocus();
  expect(name).toHaveValue('Existing');
  expect(name).toHaveAccessibleDescription('name must be unique');
  expect(
    screen.getByRole('button', { name: 'Validate saved flow' }),
  ).toBeDisabled();
});

it.each([
  ['totp', { issuer: 'Original', digits: 8, algorithm: 'SHA256' }, 'Original'],
  ['webauthn', { rpName: 'Legacy', userVerification: 'required' }, 'Legacy'],
] as const)(
  'explains and retains existing %s settings on unrelated edits',
  async (type, config, value) => {
    const flow = makeAuthFlow({
      id: 'a',
      steps: [{ id: 'otp', order: 1, type, required: true, config }],
    });
    let body: unknown;
    server.use(
      http.get(path, () => HttpResponse.json(flow)),
      http.put(path, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(flow);
      }),
    );
    open();
    fireEvent.click(await screen.findByTestId('flow-step-node-otp'));
    fireEvent.click(screen.getByRole('button', { name: 'config' }));
    expect(screen.getByText(/no effect at sign-in/)).toBeVisible();
    expect(screen.getByText(value)).toBeVisible();
    expect(screen.queryByDisplayValue(value)).toBeNull();
    fireEvent.change(screen.getByLabelText('Flow name'), {
      target: { value: 'Renamed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Authentication flow saved.');
    expect(body).toMatchObject({ steps: flow.steps });
  },
);
