import { expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeNhiIdentity } from '../../../test/mocks/data';
import { mockMe, SignedIn } from '../../../test/signedIn';
import NhiDetailPage from '../NhiDetailPage';
import NhiListPage from '../NhiListPage';

const base = '/admin/realms/test-realm/nhi';
const identity = makeNhiIdentity({
  id: 'one',
  name: 'sensor',
  certificateFingerprint: null,
});
const certificate = {
  certificatePem: 'public.fixture',
  privateKeyPem: 'private.fixture',
  info: {
    fingerprint: 'SHA256:ab:cd',
    subject: 'CN=sensor',
    issuer: 'CN=sensor',
    notBefore: '2026-01-01T00:00:00Z',
    notAfter: '2027-01-01T00:00:00Z',
  },
};
const options = {
  initialUrl: '/console/realms/test-realm/nhi/one',
  routePattern: '/console/realms/:name/nhi/:id',
};
const button = (name: string) => screen.getByRole('button', { name });
function expectKeyLocal() {
  expect(screen.getByLabelText('Private key (PEM)')).toHaveValue(
    certificate.privateKeyPem,
  );
  for (const live of document.querySelectorAll(
    '[role=status], [role=alert], [aria-live]',
  )) {
    expect(live).not.toHaveTextContent(certificate.privateKeyPem);
    expect(live.querySelector('textarea')).toBeNull();
  }
}

it('issues a device certificate, keeps the key local through a retry, lists it and confirms revocation', async () => {
  const writes: unknown[] = [];
  let issued: unknown;
  let revoked = false;
  server.use(
    http.get(base + '/one', () => HttpResponse.json(identity)),
    http.post(base + '/device-certificates', async ({ request }) => {
      issued = await request.json();
      return HttpResponse.json(certificate, { status: 201 });
    }),
    http.get(base + '/one/credentials', () =>
      HttpResponse.json(
        writes.length < 2
          ? []
          : [
              {
                id: 'cert',
                credentialType: 'CERTIFICATE',
                tlsAuthMode: 'SELF_SIGNED',
                name: 'second',
                certThumbprintS256: 'pinned',
                certSubject: certificate.info.subject,
                certNotAfter: certificate.info.notAfter,
                enabled: true,
                revoked,
                status: revoked ? 'revoked' : 'active',
              },
            ],
      ),
    ),
    http.post(base + '/one/credentials', async ({ request }) => {
      writes.push(await request.json());
      return writes.length === 1
        ? HttpResponse.json({ message: 'Name in use' }, { status: 409 })
        : HttpResponse.json({ id: 'cert' }, { status: 201 });
    }),
    http.post(base + '/one/credentials/cert/revoke', () => {
      revoked = true;
      return HttpResponse.json({});
    }),
  );
  const { queryClient } = render(<NhiDetailPage />, options);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Issue certificate' }),
  );
  fireEvent.change(screen.getByLabelText('Key algorithm'), {
    target: { value: 'RSA_2048' },
  });
  fireEvent.change(screen.getByLabelText('Validity (days)'), {
    target: { value: '30' },
  });
  fireEvent.click(button('Issue certificate'));
  await screen.findByText('SHA256:ab:cd');
  expect(issued).toEqual({
    name: 'sensor',
    subjectCommonName: 'sensor',
    keyAlgorithm: 'RSA_2048',
    validityDays: 30,
  });
  expect(writes).toHaveLength(0);
  expectKeyLocal();
  fireEvent.change(screen.getByLabelText('Allowed IP ranges'), {
    target: { value: '192.0.2.10, 2001:db8::/32' },
  });
  fireEvent.click(button('Register certificate'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Name in use');
  expectKeyLocal();
  fireEvent.change(screen.getByLabelText('Credential name'), {
    target: { value: 'second' },
  });
  fireEvent.click(button('Register certificate'));
  expect(await screen.findByText(/Certificate registered/)).toBeInTheDocument();
  expect(writes[1]).toEqual({
    credentialType: 'CERTIFICATE',
    name: 'second',
    allowedIpRanges: ['192.0.2.10', '2001:db8::/32'],
    tlsAuthMode: 'SELF_SIGNED',
    certificatePem: certificate.certificatePem,
  });
  expect(JSON.stringify(writes)).not.toContain(certificate.privateKeyPem);
  fireEvent.click(button('Dismiss'));
  expect(screen.queryByLabelText('Private key (PEM)')).toBeNull();
  await waitFor(() =>
    expect(
      JSON.stringify(
        queryClient
          .getMutationCache()
          .getAll()
          .map((m) => m.state.data),
      ),
    ).not.toContain(certificate.privateKeyPem),
  );
  const row = (await screen.findByText('second')).closest('tr')!;
  expect(row).toHaveTextContent('CN=sensor');
  expect(row).toHaveTextContent('pinned');
  expect(row).toHaveTextContent('Self-signed');
  expect(row).not.toHaveTextContent('Never');
  fireEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('second');
  expect(revoked).toBe(false);
  fireEvent.click(button('Confirm'));
  expect(await screen.findByText('Credential revoked.')).toBeInTheDocument();
  expect(await screen.findByText('Revoked')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
});

it('keeps the issuance form on failure and distinguishes unavailable credentials from an empty list', async () => {
  server.use(
    http.get(base + '/one', () => HttpResponse.json(identity)),
    http.get(
      base + '/one/credentials',
      () => new HttpResponse(null, { status: 500 }),
      { once: true },
    ),
    http.get(base + '/one/credentials', () => HttpResponse.json([])),
    http.post(base + '/device-certificates', () =>
      HttpResponse.json({ message: 'Check the subject' }, { status: 400 }),
    ),
  );
  render(<NhiDetailPage />, options);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load credentials',
  );
  expect(screen.queryByText('No credentials created yet.')).toBeNull();
  fireEvent.click(button('Try again'));
  expect(
    await screen.findByText('No credentials created yet.'),
  ).toBeInTheDocument();
  fireEvent.click(button('Issue certificate'));
  fireEvent.change(screen.getByLabelText('Common name (CN)'), {
    target: { value: 'office' },
  });
  fireEvent.click(button('Issue certificate'));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Check the subject',
  );
  expect(screen.getByLabelText('Common name (CN)')).toHaveValue('office');
});

it('hides certificate writes for viewers', async () => {
  mockMe({ roles: ['view-only'] });
  server.use(
    http.get(base + '/one', () => HttpResponse.json(identity)),
    http.get(base + '/one/credentials', () =>
      HttpResponse.json([
        {
          id: 'cert',
          name: 'pinned',
          credentialType: 'CERTIFICATE',
          tlsAuthMode: 'SELF_SIGNED',
          status: 'active',
        },
      ]),
    ),
  );
  render(
    <SignedIn>
      <NhiDetailPage />
    </SignedIn>,
    options,
  );
  await screen.findByText('pinned');
  await screen.findByText(/Read-only/);
  expect(
    screen.queryByRole('button', {
      name: /Issue certificate|Create Credential|Rotate|Revoke/,
    }),
  ).toBeNull();
});

function bulk() {
  const result = render(<NhiListPage />, {
    initialUrl: '/console/realms/test-realm/nhi',
    routePattern: '/console/realms/:name/nhi',
  });
  fireEvent.click(button('Register devices'));
  return result;
}

it('validates a batch before submission, handles mixed results, and registers only the public PEM against the returned id', async () => {
  let body: unknown;
  let credential: unknown;
  server.use(
    http.post(base + '/devices/bulk-register', async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        total: 2,
        successful: 1,
        failed: 1,
        results: [
          {
            name: 'sensor',
            success: true,
            id: 'one',
            certificateInfo: certificate.info,
            privateKeyPem: certificate.privateKeyPem,
            certificatePem: certificate.certificatePem,
          },
          {
            name: 'other',
            success: false,
            id: 'two',
            error: 'NHI identity already exists',
          },
        ],
      });
    }),
    http.post(base + '/one/credentials', async ({ request }) => {
      credential = await request.json();
      return HttpResponse.json({ id: 'cred' });
    }),
  );
  const { queryClient } = bulk();
  const names = screen.getByLabelText('Device names');
  for (const value of [
    'a',
    'same\nsame',
    Array.from({ length: 1001 }, (_, i) => 'device' + i).join('\n'),
  ]) {
    fireEvent.change(names, { target: { value } });
    fireEvent.click(button('Review registration'));
    expect(screen.getByRole('alert')).toHaveTextContent(/distinct names/);
    expect(names).toHaveFocus();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  }
  fireEvent.change(names, { target: { value: ' sensor \n\nother' } });
  fireEvent.change(screen.getByLabelText('Permission Scopes'), {
    target: { value: 'read, write' },
  });
  fireEvent.change(screen.getByLabelText('Tags'), {
    target: { value: 'fleet' },
  });
  fireEvent.click(screen.getByLabelText(/Generate a self-signed/));
  fireEvent.click(button('Review registration'));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('2');
  expect(body).toBeUndefined();
  fireEvent.click(button('Confirm'));
  expect(
    await screen.findByText(/1 of 2 registered.*1 failed/),
  ).toBeInTheDocument();
  expect(screen.getByText(/already exists/)).toBeInTheDocument();
  expect(body).toEqual({
    devices: ['sensor', 'other'].map((name) => ({
      name,
      permissionScopes: ['read', 'write'],
      tags: ['fleet'],
      generateCertificate: true,
      certificateKeyAlgorithm: 'ECDSA_P256',
      certificateValidityDays: 365,
    })),
  });
  expect(
    screen.getAllByRole('link', { name: 'Open identity' })[0],
  ).toHaveAttribute('href', options.initialUrl);
  expect(
    screen.getAllByRole('link', { name: 'Open identity' })[0],
  ).toHaveAttribute('target', '_blank');
  fireEvent.click(screen.getByText('View key and register certificate'));
  expectKeyLocal();
  fireEvent.click(button('Register certificate'));
  expect(await screen.findByText(/Certificate registered/)).toBeInTheDocument();
  expect(credential).toEqual({
    name: 'sensor',
    tlsAuthMode: 'SELF_SIGNED',
    credentialType: 'CERTIFICATE',
    certificatePem: certificate.certificatePem,
  });
  fireEvent.click(button('Dismiss'));
  expect(screen.queryByLabelText('Private key (PEM)')).toBeNull();
  await waitFor(() =>
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0),
  );
});

it('locks the batch confirmation, allows retry and reports zero successful registrations', async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const requests: unknown[] = [];
  server.use(
    http.post(base + '/devices/bulk-register', async ({ request }) => {
      requests.push(await request.json());
      await pending;
      return requests.length === 1
        ? new HttpResponse(null, { status: 500 })
        : HttpResponse.json({
            total: 1,
            successful: 0,
            failed: 1,
            results: [
              {
                name: 'sensor',
                id: '',
                success: false,
                error: 'Registration refused',
              },
            ],
          });
    }),
  );
  bulk();
  fireEvent.change(screen.getByLabelText('Device names'), {
    target: { value: 'sensor' },
  });
  fireEvent.click(button('Review registration'));
  const confirm = button('Confirm');
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(confirm).toBeDisabled());
  expect(screen.getByRole('alertdialog')).toHaveAttribute('aria-busy', 'true');
  finish();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(requests).toEqual([{ devices: [{ name: 'sensor' }] }]);
  fireEvent.click(confirm);
  expect(
    await screen.findByText(/0 of 1 registered.*1 failed/),
  ).toBeInTheDocument();
  expect(screen.getByText('Registration refused')).toBeInTheDocument();
  expect(screen.queryByText('Registered')).toBeNull();
});
