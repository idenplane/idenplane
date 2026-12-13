import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeNhiIdentity } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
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
  fireEvent.click(await screen.findByRole('button', { name: 'Create Credential' }));
}

describe('NhiDetailPage credentials', () => {
  beforeEach(() => {
    server.use(
      http.get(BASE, () => HttpResponse.json(makeNhiIdentity({ id: 'nhi-1', name: 'billing-bot' }))),
      http.get(`${BASE}/credentials`, () => HttpResponse.json([])),
    );
  });

  it('clears optional identity settings when their inputs are empty', async () => {
    const identity = makeNhiIdentity({ id: 'nhi-1', description: 'Old description', agentPurpose: 'Old purpose' });
    let saved: unknown;
    server.use(
      http.get(BASE, () => HttpResponse.json(identity)),
      http.put(BASE, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(identity);
      }),
    );
    renderDetail();
    fireEvent.change(await screen.findByDisplayValue('Old description'), { target: { value: '' } });
    fireEvent.change(screen.getByDisplayValue('Old purpose'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toMatchObject({ description: null, agentPurpose: null }));
  });

  it('creates a JWT credential with its public key and claim rules', async () => {
    const sent = onCreate({ credentialType: 'JWT' });
    await openCreateDialog();
    fireEvent.change(screen.getByLabelText('Credential Type'), { target: { value: 'JWT' } });
    fireEvent.change(credentialName(), { target: { value: 'signing-key' } });
    fireEvent.change(screen.getByLabelText('Public key (PEM)'), {
      target: { value: '-----BEGIN PUBLIC KEY-----\nMFkw…\n-----END PUBLIC KEY-----' },
    });
    fireEvent.change(screen.getByLabelText('Signing algorithm'), { target: { value: 'ES256' } });
    fireEvent.change(screen.getByLabelText(/Audience/), {
      target: { value: 'https://id.example.com/realms/test-realm' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(sent.body).toEqual({
        credentialType: 'JWT',
        name: 'signing-key',
        rotationRequired: false,
        publicKeyPem: '-----BEGIN PUBLIC KEY-----\nMFkw…\n-----END PUBLIC KEY-----',
        jwtSigningAlgorithm: 'ES256',
        jwtAudience: 'https://id.example.com/realms/test-realm',
      }),
    );
  });

  it('can register a JWK Set URL instead of a PEM key', async () => {
    const sent = onCreate({ credentialType: 'JWT' });
    await openCreateDialog();
    fireEvent.change(screen.getByLabelText('Credential Type'), { target: { value: 'JWT' } });
    fireEvent.change(credentialName(), { target: { value: 'workload' } });
    fireEvent.change(screen.getByLabelText('Public keys'), { target: { value: 'jwksUri' } });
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
    fireEvent.change(screen.getByLabelText('Credential Type'), { target: { value: 'JWT' } });
    fireEvent.change(credentialName(), { target: { value: 'k8s' } });
    fireEvent.change(screen.getByLabelText('Public keys'), { target: { value: 'jwksFromIssuer' } });
    expect(screen.queryByLabelText('Public key (PEM)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('JWK Set URL')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Issuer/)).toBeRequired();
    fireEvent.change(screen.getByLabelText(/Issuer/), {
      target: { value: 'https://oidc.k8s.example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Subject/), {
      target: { value: 'system:serviceaccount:payments:billing' },
    });
    fireEvent.change(screen.getByLabelText(/Longest assertion lifetime/), { target: { value: '3600' } });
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

  it('shows the OAUTH secret once, not its prefix', async () => {
    const sent = onCreate({ credentialType: 'OAUTH', keyPrefix: 'nhi_abcd', plainKey: 'nhi_abcd-secret-value' });
    await openCreateDialog();
    fireEvent.change(screen.getByLabelText('Credential Type'), { target: { value: 'OAUTH' } });
    fireEvent.change(credentialName(), { target: { value: 'client-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('nhi_abcd-secret-value')).toBeInTheDocument();
    expect(sent.body).toEqual({ credentialType: 'OAUTH', name: 'client-secret', rotationRequired: false });
    expect(screen.queryByLabelText('Public key (PEM)')).not.toBeInTheDocument();
  });
});
