import { webcrypto } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { CertificateScope } from '../../../api/mtls';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import CertificateSection from '../CertificateSection';

const base = '/admin/realms/acme';
const pem = '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----';
const fingerprint = 'a'.repeat(41) + '_-';
const createdAt = '2026-05-17T14:00:00Z';
const certificate = {
  id: 'record-1',
  subject: 'CN=Device',
  x5tS256: fingerprint,
  notAfter: '2028-05-17T14:00:00Z',
  createdAt,
};
const revoked = {
  id: 'record-1',
  x5tS256: fingerprint,
  issuerDn: '2.5.4.3=acme',
  serialNumber: '1af',
  reason: 'Lost device',
  createdAt,
};
const ca = { kind: 'ca', realm: 'acme' } as const;
const deny = { kind: 'revoked', realm: 'acme' } as const;
const caPath = base + '/tls-trust-anchors';
const revokedPath = base + '/tls-revoked-certificates';

function show(scope: CertificateScope) {
  return render(<CertificateSection scope={scope} canWrite />);
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function dialogButton(name: string) {
  return within(screen.getByRole('alertdialog')).getByRole('button', { name });
}

const cases = [
  {
    scope: ca,
    path: caPath,
    empty: /no trusted CAs/i,
    add: 'Add trusted CA',
    review: 'Review CA',
    added: 'Trusted CA added.',
    remove: 'Remove CA',
    removed: 'Trusted CA removed.',
    warning: /may lose access on their next request/i,
  },
  {
    scope: {
      kind: 'client',
      realm: 'acme',
      clientId: 'client-1',
      clientName: 'billing',
    },
    path: base + '/clients/client-1/tls-certificates',
    empty: /no certificates registered/i,
    add: 'Register certificate',
    review: 'Review certificate',
    added: 'Client certificate registered.',
    remove: 'Remove certificate',
    removed: 'Client certificate removed.',
    warning: /other clients can still use/i,
  },
  {
    scope: deny,
    path: revokedPath,
    empty: /no revoked certificates/i,
    add: 'Revoke certificate',
    review: 'Review revocation',
    added: 'Certificate revoked.',
    remove: 'Remove revocation',
    removed: 'Revocation removed.',
    warning: /allow the certificate to authenticate again/i,
  },
] as const;

describe('mTLS certificates', () => {
  it('previews the base64url SHA-256 fingerprint of the decoded PEM during review', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('crypto', webcrypto);
    try {
      server.use(http.get(revokedPath, () => HttpResponse.json([])));
      show(deny);
      await user.click(button('Revoke certificate'));
      fireEvent.change(screen.getByLabelText('Certificate (PEM)'), {
        target: { value: pem },
      });
      await user.click(button('Review revocation'));
      const dialog = within(screen.getByRole('alertdialog'));
      expect(
        await dialog.findByText('tdQEXD9Gb6kf4sxqvnkjKhpXzfEE96JucW4KHieJ33g'),
      ).toHaveAttribute('dir', 'ltr');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(cases)(
    'lists, adds, inspects and removes the $scope.kind entry',
    async (item) => {
      const user = userEvent.setup();
      const removing = Promise.withResolvers<void>();
      const isRevoked = item.scope.kind === 'revoked';
      const row = isRevoked ? revoked : certificate;
      let present = false;
      let deletes = 0;
      let detailRequests = 0;
      const writes: unknown[] = [];
      server.use(
        http.get(item.path, () => HttpResponse.json(present ? [row] : [])),
        http.get(item.path + '/record-1', () => {
          detailRequests++;
          return HttpResponse.json(
            isRevoked
              ? revoked
              : {
                  ...certificate,
                  issuer: 'CN=Issuing CA',
                  certificatePem: pem,
                  notBefore: '2026-04-01T00:00:00Z',
                  serialNumber: 'ab12',
                },
          );
        }),
        http.post(item.path, async ({ request }) => {
          writes.push(await request.json());
          present = true;
          return HttpResponse.json(row, { status: 201 });
        }),
        http.delete(item.path + '/record-1', async () => {
          deletes++;
          await removing.promise;
          present = false;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      show(item.scope);
      expect(await screen.findByText(item.empty)).toBeInTheDocument();
      await user.click(button(item.add));
      const text = screen.getByLabelText('Certificate (PEM)');
      if (item.scope.kind === 'client') {
        await user.upload(
          screen.getByLabelText('Choose certificate file'),
          new File([pem], 'client.crt'),
        );
        expect(
          await screen.findByText(/certificate loaded/i),
        ).toBeInTheDocument();
        expect(text).toHaveValue(pem);
      } else {
        await user.click(text);
        await user.paste(pem);
      }
      if (isRevoked)
        await user.type(
          screen.getByLabelText('Reason (optional)'),
          'Lost device',
        );
      await user.click(button(item.review));
      if (item.scope.kind === 'client')
        expect(screen.getByRole('alertdialog')).toHaveTextContent('billing');
      if (isRevoked) {
        expect(screen.getByRole('alertdialog')).toHaveTextContent(
          /next request.*both authentication methods/i,
        );
        await user.click(dialogButton('Cancel'));
        expect(text).toHaveValue(pem);
        await user.click(button(item.review));
      }
      expect(writes).toHaveLength(0);
      await user.click(dialogButton(item.add));
      expect(await screen.findByText(item.added)).toBeInTheDocument();
      expect(writes).toEqual([
        { certificatePem: pem, ...(isRevoked && { reason: 'Lost device' }) },
      ]);
      expect(await screen.findByText(fingerprint)).toHaveAttribute(
        'dir',
        'ltr',
      );
      expect(detailRequests).toBe(0);
      await user.click(button('View details'));
      if (isRevoked) {
        expect(await screen.findByText('Lost device')).toBeInTheDocument();
        expect(screen.queryByText('Certificate (PEM)')).not.toBeInTheDocument();
      } else {
        expect(await screen.findByText('CN=Issuing CA')).toBeInTheDocument();
        expect(
          screen
            .getByText('Valid from')
            .nextElementSibling?.querySelector('time'),
        ).toHaveTextContent('2026');
        expect(
          screen.getByText('Valid until').nextElementSibling,
        ).toHaveTextContent('2028');
        expect(screen.getByText('ab12')).toBeInTheDocument();
        await user.click(screen.getByText('Certificate (PEM)'));
        expect(screen.getByText(/BEGIN CERTIFICATE/)).toBeVisible();
      }
      expect(detailRequests).toBe(1);
      await user.click(button(item.remove));
      expect(screen.getByRole('alertdialog')).toHaveTextContent(item.warning);
      expect(screen.getByRole('alertdialog')).toHaveTextContent(fingerprint);
      await user.click(dialogButton('Cancel'));
      expect(deletes).toBe(0);
      await user.click(button(item.remove));
      await user.dblClick(dialogButton(item.remove));
      await waitFor(() => expect(deletes).toBe(1));
      expect(dialogButton('Cancel')).toBeDisabled();
      expect(dialogButton(item.remove)).toHaveAttribute('aria-busy', 'true');
      removing.resolve();
      expect(await screen.findByText(item.removed)).toBeInTheDocument();
      expect(await screen.findByText(item.empty)).toBeInTheDocument();
      expect(deletes).toBe(1);
    },
  );

  it.each([
    ['fingerprint', { x5tS256: fingerprint }],
    ['issuer', { issuerDn: 'CN=Acme', serialNumber: '01:AF' }],
  ] as const)(
    'revokes by %s without including stale PEM or an empty reason',
    async (mode, expected) => {
      const user = userEvent.setup();
      let sent;
      server.use(
        http.get(revokedPath, () => HttpResponse.json([])),
        http.post(revokedPath, async ({ request }) => {
          sent = await request.json();
          return HttpResponse.json(revoked, { status: 201 });
        }),
      );
      show(deny);
      await user.click(button('Revoke certificate'));
      fireEvent.change(screen.getByLabelText('Certificate (PEM)'), {
        target: { value: pem },
      });
      await user.selectOptions(screen.getByRole('combobox'), mode);
      if (mode === 'issuer') {
        await user.type(
          screen.getByLabelText('Issuer DN (RFC 4514)'),
          'CN=Acme',
        );
        await user.type(screen.getByLabelText('Serial number'), '01:AF');
      } else {
        const field = screen.getByLabelText(/SHA-256 fingerprint/);
        fireEvent.change(field, { target: { value: 'short' } });
        expect(field).toBeInvalid();
        fireEvent.change(field, { target: { value: fingerprint } });
      }
      await user.click(button('Review revocation'));
      expect(screen.getByRole('alertdialog')).toHaveTextContent(
        mode === 'issuer' ? '01:AF' : fingerprint,
      );
      expect(sent).toBeUndefined();
      await user.click(dialogButton('Revoke certificate'));
      await waitFor(() => expect(sent).toEqual(expected));
    },
  );

  it('refuses private keys, oversized files and certificate bundles locally', async () => {
    const user = userEvent.setup();
    server.use(http.get(caPath, () => HttpResponse.json([])));
    show(ca);
    await user.click(button('Add trusted CA'));
    const file = screen.getByLabelText('Choose certificate file');
    const text = screen.getByLabelText('Certificate (PEM)');
    await user.upload(file, new File(['a'.repeat(65537)], 'large.pem'));
    expect(await screen.findByText(/exceeds 64 KiB/i)).toBeInTheDocument();
    await user.upload(
      file,
      new File([pem + '\n-----BEGIN PRIVATE KEY-----'], 'key.pem'),
    );
    expect(
      await screen.findByText(/remove the private key/i),
    ).toBeInTheDocument();
    expect(text).toHaveValue('');
    fireEvent.change(text, { target: { value: pem + '\n' + pem } });
    expect(screen.getByText(/exactly one PEM/i)).toBeInTheDocument();
    expect(button('Review CA')).toBeDisabled();
    fireEvent.change(text, {
      target: { value: pem + '\n-----BEGIN RSA PRIVATE KEY-----' },
    });
    expect(button('Review CA')).toBeDisabled();
    expect(screen.queryByText(/BEGIN RSA PRIVATE KEY/)).not.toBeInTheDocument();
  });

  it('opens the file chooser and handles a failed read locally', async () => {
    const user = userEvent.setup();
    server.use(http.get(caPath, () => HttpResponse.json([])));
    show(ca);
    await user.click(button('Add trusted CA'));
    const input = screen.getByLabelText('Choose certificate file');
    const choose = vi.spyOn(input, 'click');
    await user.click(button('Choose certificate file'));
    expect(choose).toHaveBeenCalledOnce();
    choose.mockRestore();
    const pending = Promise.withResolvers<string>();
    const file = new File([], 'missing.pem');
    vi.spyOn(file, 'text').mockReturnValueOnce(pending.promise);
    await user.upload(input, file);
    expect(
      await screen.findByRole('button', { name: 'Reading file…' }),
    ).toBeDisabled();
    expect(button('Review CA')).toBeDisabled();
    pending.reject(new Error('local filesystem details'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not read the file/i,
    );
    expect(
      screen.queryByText(/local filesystem details/i),
    ).not.toBeInTheDocument();
  });

  it('keeps a rejected upload editable, shows the server reason and never announces the PEM', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(caPath, () => HttpResponse.json([])),
      http.post(caPath, () =>
        HttpResponse.json(
          { message: 'certificatePem: not a usable CA' },
          { status: 400 },
        ),
      ),
    );
    show(ca);
    await user.click(button('Add trusted CA'));
    const text = screen.getByLabelText('Certificate (PEM)');
    fireEvent.change(text, { target: { value: pem } });
    await user.click(button('Review CA'));
    await user.click(dialogButton('Add trusted CA'));
    expect(await screen.findByText(/not a usable CA/)).toBeInTheDocument();
    await user.click(dialogButton('Cancel'));
    expect(screen.getByRole('alert')).toHaveTextContent(/not a usable CA/);
    expect(screen.getByRole('alert')).not.toHaveTextContent('QUJD');
    expect(text).toHaveValue(pem);
    expect(text).toHaveFocus();
  });

  it('shows the server refusal in the removal dialog and allows retry', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(caPath, () => HttpResponse.json([certificate])),
      http.delete(caPath + '/record-1', () =>
        HttpResponse.json({ message: 'CA is locked' }, { status: 409 }),
      ),
    );
    show(ca);
    await user.click(await screen.findByRole('button', { name: 'Remove CA' }));
    await user.click(dialogButton('Remove CA'));
    expect(await screen.findByText('CA is locked')).toBeInTheDocument();
    expect(dialogButton('Remove CA')).toBeEnabled();
    expect(screen.queryByText('Trusted CA removed.')).not.toBeInTheDocument();
  });

  it('retries a failed list and detail and reports a missing entry', async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<void>();
    server.use(
      http.get(
        caPath,
        async () => {
          await pending.promise;
          return new HttpResponse(null, { status: 503 });
        },
        { once: true },
      ),
      http.get(caPath, () => HttpResponse.json([certificate])),
      http.get(
        caPath + '/record-1',
        () => new HttpResponse(null, { status: 503 }),
        { once: true },
      ),
      http.get(
        caPath + '/record-1',
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    show(ca);
    expect(screen.getByText('Loading trusted CAs…')).toBeInTheDocument();
    pending.resolve();
    expect(
      await screen.findByText('Could not load trusted CAs.'),
    ).toBeInTheDocument();
    await user.click(button('Try again'));
    await user.click(
      await screen.findByRole('button', { name: 'View details' }),
    );
    expect(
      await screen.findByText('Could not load certificate details.'),
    ).toBeInTheDocument();
    await user.click(button('Try again'));
    expect(
      await screen.findByText('This entry no longer exists.'),
    ).toBeInTheDocument();
  });
});
