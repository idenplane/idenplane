import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeNhiIdentity } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import { mockMe, SignedIn } from '../../../test/signedIn';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import NhiDetailPage from '../NhiDetailPage';

const BASE = '/admin/realms/test-realm/nhi/nhi-1';

function renderDetail() {
  return render(<NhiDetailPage />, {
    initialUrl: '/console/realms/test-realm/nhi/nhi-1',
    routePattern: '/console/realms/:name/nhi/:id',
  });
}

/** Captures the body of the create-credential request and answers with `reply`. */
function onCreate(reply: Record<string, unknown>): { body: unknown } {
  const sent: { body: unknown } = { body: undefined };
  server.use(
    http.post(`${BASE}/credentials`, async ({ request }) => {
      sent.body = await request.json();
      return HttpResponse.json(
        {
          id: 'cred-new',
          name: 'new',
          keyPrefix: null,
          expiresAt: null,
          revoked: false,
          enabled: true,
          rotationRequired: false,
          ...reply,
        },
        { status: 201 },
      );
    }),
  );
  return sent;
}

/** The create dialog's Name field (the settings form has one too). */
function credentialName(): HTMLElement {
  return document.getElementById('field-cred-name')!;
}

async function openCreateDialog() {
  renderDetail();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Create Credential' }),
  );
}

describe('NhiDetailPage lifecycle', () => {
  const provisioning = makeNhiIdentity({
    id: 'nhi-1',
    lifecycleStatus: 'PROVISIONING',
  });
  afterEach(resetI18nForTests);

  beforeEach(() => {
    server.use(
      http.get(BASE, () => HttpResponse.json(provisioning)),
      http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
    );
  });

  it('activates once, refreshes credential status and marks the list stale', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let activations = 0;
    server.use(
      http.get(`${BASE}/credentials`, () =>
        HttpResponse.json([
          {
            id: 'cred-1',
            name: 'workload',
            credentialType: 'API_KEY',
            status: activations ? 'active' : 'identity_inactive',
          },
        ]),
      ),
      http.post(`${BASE}/activate`, async () => {
        activations++;
        await pending;
        return HttpResponse.json({
          ...provisioning,
          lifecycleStatus: 'ACTIVE',
        });
      }),
    );
    const { queryClient } = renderDetail();
    const listKey = ['nhi-identities', 'test-realm'];
    queryClient.setQueryData(listKey, [provisioning]);
    await screen.findByText('Identity inactive');
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Unsaved' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    const busy = await screen.findByRole('button', { name: 'Activating...' });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(screen.getByRole('button', { name: 'Decommission' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    finish();
    expect(await screen.findByText('Identity activated.')).toBeInTheDocument();
    expect(activations).toBe(1);
    expect(screen.getByLabelText('Description')).toHaveValue('Unsaved');
    expect(screen.getByText('ACTIVE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Suspend' })).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Activate' }),
    ).not.toBeInTheDocument();
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(await screen.findByText('Active')).toBeInTheDocument();
  });

  it('keeps a failed activation retryable and explains when the identity is disabled', async () => {
    const identity = { ...provisioning, enabled: false };
    let credentialReads = 0;
    server.use(
      http.get(BASE, () => HttpResponse.json(identity)),
      http.get(`${BASE}/credentials`, () => {
        credentialReads++;
        return HttpResponse.json([]);
      }),
      http.post(
        `${BASE}/activate`,
        () => new HttpResponse(null, { status: 409 }),
        { once: true },
      ),
      http.post(`${BASE}/activate`, () => {
        identity.lifecycleStatus = 'ACTIVE';
        return HttpResponse.json(identity);
      }),
      http.put(BASE, async ({ request }) => {
        Object.assign(identity, await request.json());
        return HttpResponse.json(identity);
      }),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Activate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to activate identity.',
    );
    expect(screen.getByText('PROVISIONING')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    expect(
      await screen.findByText(
        'Enable the identity before it can authenticate.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const reads = credentialReads;
    fireEvent.click(screen.getByLabelText('Enabled'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(
        screen.queryByText('Enable the identity before it can authenticate.'),
      ).not.toBeInTheDocument(),
    );
    expect(credentialReads).toBeGreaterThan(reads);
  });

  it('refreshes the available action after another admin activates the identity', async () => {
    server.use(
      http.get(BASE, () => HttpResponse.json(provisioning), { once: true }),
      http.get(BASE, () =>
        HttpResponse.json({ ...provisioning, lifecycleStatus: 'ACTIVE' }),
      ),
      http.post(
        `${BASE}/activate`,
        () => new HttpResponse(null, { status: 409 }),
      ),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Activate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to activate identity.',
    );
    expect(
      await screen.findByRole('button', { name: 'Suspend' }),
    ).toBeEnabled();
  });

  it('offers activation and reports success in Arabic', async () => {
    await setLanguage('ar');
    server.use(
      http.post(`${BASE}/activate`, () =>
        HttpResponse.json({ ...provisioning, lifecycleStatus: 'ACTIVE' }),
      ),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'تنشيط' }));
    expect(await screen.findByText('تم تنشيط الهوية.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تعليق' })).toBeEnabled();
  });

  it('keeps suspension, reactivation and terminal decommissioning separate', async () => {
    server.use(
      http.get(BASE, () =>
        HttpResponse.json({ ...provisioning, lifecycleStatus: 'ACTIVE' }),
      ),
      http.post(`${BASE}/suspend`, () =>
        HttpResponse.json({ ...provisioning, lifecycleStatus: 'SUSPENDED' }),
      ),
      http.post(`${BASE}/reactivate`, () =>
        HttpResponse.json({ ...provisioning, lifecycleStatus: 'ACTIVE' }),
      ),
      http.post(`${BASE}/decommission`, () =>
        HttpResponse.json({
          ...provisioning,
          lifecycleStatus: 'DECOMMISSIONED',
          enabled: false,
        }),
      ),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Identity suspended.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Activate' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }));
    expect(
      await screen.findByText('Identity reactivated.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Decommission' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      /revokes all its credentials/i,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByText('Identity decommissioned.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /activate|suspend|decommission/i }),
    ).not.toBeInTheDocument();
  });

  it('hides activation for a read-only admin', async () => {
    mockMe({ roles: ['view-only'] });
    render(
      <SignedIn>
        <NhiDetailPage />
      </SignedIn>,
      {
        initialUrl: '/console/realms/test-realm/nhi/nhi-1',
        routePattern: '/console/realms/:name/nhi/:id',
      },
    );
    await screen.findByText(/Read-only: your admin role/);
    expect(
      screen.queryByRole('button', { name: 'Activate' }),
    ).not.toBeInTheDocument();
  });
});

describe('NhiDetailPage credentials', () => {
  beforeEach(() => {
    server.use(
      http.get(BASE, () =>
        HttpResponse.json(
          makeNhiIdentity({ id: 'nhi-1', name: 'billing-bot' }),
        ),
      ),
      http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
    );
  });

  it('distinguishes a missing identity from a transient load failure and retries', async () => {
    server.use(
      http.get(BASE, () => new HttpResponse(null, { status: 500 }), {
        once: true,
      }),
      http.get(BASE, () => new HttpResponse(null, { status: 404 })),
    );
    renderDetail();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the identity',
    );
    expect(screen.queryByText('Identity not found.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Identity not found.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('confirms key replacement, handles clipboard failure and discards the key on dismissal', async () => {
    let requests = 0;
    server.use(
      http.get(`${BASE}/credentials`, () =>
        HttpResponse.json([
          {
            id: 'key',
            credentialType: 'API_KEY',
            name: 'old',
            enabled: true,
          },
        ]),
      ),
      http.post(`${BASE}/credentials/key/rotate`, () => {
        requests++;
        return HttpResponse.json({
          newCredential: { plainKey: 'replacement.fixture' },
        });
      }),
    );
    const { queryClient } = renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Rotate' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      /stop working immediately/,
    );
    expect(requests).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('replacement.fixture')).toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveTextContent(
      'replacement.fixture',
    );
    expect(requests).toBe(1);
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(undefined);
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not copy.',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(await screen.findByText('Copied')).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith('replacement.fixture');
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() =>
      expect(screen.queryByText('replacement.fixture')).toBeNull(),
    );
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0),
    );
  });

  it('retains certificate rotation inputs on failure and converts the overlap to seconds', async () => {
    const requests: unknown[] = [];
    server.use(
      http.get(`${BASE}/credentials`, () =>
        HttpResponse.json([
          {
            id: 'cert',
            credentialType: 'CERTIFICATE',
            name: 'sensor',
            tlsAuthMode: 'SELF_SIGNED',
          },
        ]),
      ),
      http.post(`${BASE}/credentials/cert/rotate`, async ({ request }) => {
        requests.push(await request.json());
        return requests.length === 1
          ? HttpResponse.json({ message: 'Invalid PEM' }, { status: 400 })
          : HttpResponse.json({ newCredential: { id: 'new' } });
      }),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Rotate' }));
    const pem = screen.getByLabelText('New certificate (PEM)');
    fireEvent.change(pem, { target: { value: 'public.fixture' } });
    fireEvent.change(screen.getByLabelText('Overlap (hours)'), {
      target: { value: '2' },
    });
    fireEvent.submit(pem.closest('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid PEM');
    expect(pem).toHaveValue('public.fixture');
    fireEvent.submit(pem.closest('form')!);
    expect(
      await screen.findByText('Certificate credential rotated.'),
    ).toBeInTheDocument();
    expect(requests[1]).toEqual({
      certificatePem: 'public.fixture',
      overlapSeconds: 7200,
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a failed identity deletion in the dialog and announces success after navigating away', async () => {
    server.use(
      http.delete(BASE, () => new HttpResponse(null, { status: 409 }), {
        once: true,
      }),
      http.delete(BASE, () => new HttpResponse(null, { status: 204 })),
    );
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    fireEvent.click(confirm);
    expect(screen.getByRole('alertdialog')).toContainElement(
      await screen.findByRole('alert'),
    );
    fireEvent.click(confirm);
    expect(await screen.findByText('Identity deleted.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('clears optional identity settings when their inputs are empty', async () => {
    const identity = makeNhiIdentity({
      id: 'nhi-1',
      description: 'Old description',
      agentPurpose: 'Old purpose',
    });
    let saved: unknown;
    server.use(
      http.get(BASE, () => HttpResponse.json(identity)),
      http.put(BASE, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(identity);
      }),
    );
    renderDetail();
    fireEvent.change(await screen.findByDisplayValue('Old description'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByDisplayValue('Old purpose'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(saved).toMatchObject({ description: null, agentPurpose: null }),
    );
  });

  it('creates a JWT credential with its public key and claim rules', async () => {
    const sent = onCreate({ credentialType: 'JWT' });
    await openCreateDialog();
    fireEvent.change(screen.getByLabelText('Credential Type'), {
      target: { value: 'JWT' },
    });
    fireEvent.change(credentialName(), { target: { value: 'signing-key' } });
    fireEvent.change(screen.getByLabelText('Public key (PEM)'), {
      target: {
        value: '-----BEGIN PUBLIC KEY-----\nMFkw…\n-----END PUBLIC KEY-----',
      },
    });
    fireEvent.change(screen.getByLabelText('Signing algorithm'), {
      target: { value: 'ES256' },
    });
    fireEvent.change(screen.getByLabelText(/Audience/), {
      target: { value: 'https://id.example.com/realms/test-realm' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(sent.body).toEqual({
        credentialType: 'JWT',
        name: 'signing-key',
        rotationRequired: false,
        publicKeyPem:
          '-----BEGIN PUBLIC KEY-----\nMFkw…\n-----END PUBLIC KEY-----',
        jwtSigningAlgorithm: 'ES256',
        jwtAudience: 'https://id.example.com/realms/test-realm',
      }),
    );
  });

  it('can register a JWK Set URL instead of a PEM key', async () => {
    const sent = onCreate({ credentialType: 'JWT' });
    await openCreateDialog();
    fireEvent.change(screen.getByLabelText('Credential Type'), {
      target: { value: 'JWT' },
    });
    fireEvent.change(credentialName(), { target: { value: 'workload' } });
    fireEvent.change(screen.getByLabelText('Public keys'), {
      target: { value: 'jwksUri' },
    });
    expect(screen.queryByLabelText('Public key (PEM)')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('JWK Set URL'), {
      target: { value: 'https://workload.example.com/jwks.json' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(sent.body).toEqual({
        credentialType: 'JWT',
        name: 'workload',
        rotationRequired: false,
        jwksUri: 'https://workload.example.com/jwks.json',
      }),
    );
  });

  it('registers a Kubernetes service account token: issuer discovery, subject and a longer lifetime', async () => {
    const sent = onCreate({ credentialType: 'JWT' });
    await openCreateDialog();
    fireEvent.change(screen.getByLabelText('Credential Type'), {
      target: { value: 'JWT' },
    });
    fireEvent.change(credentialName(), { target: { value: 'k8s' } });
    fireEvent.change(screen.getByLabelText('Public keys'), {
      target: { value: 'jwksFromIssuer' },
    });
    expect(screen.queryByLabelText('Public key (PEM)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('JWK Set URL')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Issuer/)).toBeRequired();
    fireEvent.change(screen.getByLabelText(/Issuer/), {
      target: { value: 'https://oidc.k8s.example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Subject/), {
      target: { value: 'system:serviceaccount:payments:billing' },
    });
    fireEvent.change(screen.getByLabelText(/Longest assertion lifetime/), {
      target: { value: '3600' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(sent.body).toEqual({
        credentialType: 'JWT',
        name: 'k8s',
        rotationRequired: false,
        jwksFromIssuer: true,
        jwtIssuer: 'https://oidc.k8s.example.com',
        jwtSubject: 'system:serviceaccount:payments:billing',
        jwtMaxAssertionLifetime: 3600,
      }),
    );
  });

  it('sends IP restrictions with a new credential and distinguishes a stored certificate', async () => {
    server.use(
      http.get(`${BASE}/credentials`, () =>
        HttpResponse.json([
          {
            id: 'legacy',
            credentialType: 'CERTIFICATE',
            name: 'Legacy',
            enabled: true,
            tlsAuthMode: null,
            status: null,
          },
        ]),
      ),
    );
    const sent = onCreate({ credentialType: 'API_KEY' });
    await openCreateDialog();
    expect(await screen.findByText('Stored only')).toBeInTheDocument();
    fireEvent.change(credentialName(), { target: { value: 'Office' } });
    fireEvent.change(screen.getByLabelText('Allowed IP ranges'), {
      target: { value: '192.0.2.0/24, 2001:db8::1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(sent.body).toMatchObject({
        allowedIpRanges: ['192.0.2.0/24', '2001:db8::1'],
      }),
    );
  });

  it('shows the OAUTH secret once, not its prefix', async () => {
    const sent = onCreate({
      credentialType: 'OAUTH',
      keyPrefix: 'nhi_abcd',
      plainKey: 'nhi_abcd-secret-value',
    });
    await openCreateDialog();
    fireEvent.change(screen.getByLabelText('Credential Type'), {
      target: { value: 'OAUTH' },
    });
    fireEvent.change(credentialName(), { target: { value: 'client-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByText('nhi_abcd-secret-value'),
    ).toBeInTheDocument();
    expect(sent.body).toEqual({
      credentialType: 'OAUTH',
      name: 'client-secret',
      rotationRequired: false,
    });
    expect(screen.queryByLabelText('Public key (PEM)')).not.toBeInTheDocument();
  });
});
