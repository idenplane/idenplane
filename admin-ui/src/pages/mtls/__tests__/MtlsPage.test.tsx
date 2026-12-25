import { afterEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { mockMe, SignedIn } from '../../../test/signedIn';
import { setLanguage } from '../../../i18n';
import MtlsPage from '../MtlsPage';

const base = '/admin/realms/acme';

function show() {
  const settings = {
    mtlsClientAuthEnabled: true,
    mtlsTrustGlobalAnchors: false,
  };
  const patches: unknown[] = [];
  server.use(
    http.get(base, () => HttpResponse.json({ name: 'acme', ...settings })),
    http.patch(base, async ({ request }) => {
      const change = await request.json();
      patches.push(change);
      Object.assign(settings, change);
      return HttpResponse.json(settings);
    }),
    http.get(base + '/tls-revoked-certificates', () => HttpResponse.json([])),
    http.get(base + '/tls-trust-anchors', () =>
      HttpResponse.json([
        {
          id: 'a',
          x5tS256: 'x'.repeat(43),
          subject: 'CN=Root',
          notAfter: '2028-05-17T14:00:00Z',
          createdAt: '2026-05-17T14:00:00Z',
        },
      ]),
    ),
  );
  render(
    <SignedIn>
      <MtlsPage />
    </SignedIn>,
    {
      initialUrl: '/console/realms/acme/mtls',
      routePattern: '/console/realms/:name/mtls',
    },
  );
  return patches;
}

afterEach(async () => {
  await setLanguage('en');
});

describe('realm mTLS page', () => {
  it('links to clients and limits settings to super-admins while allowing managed realm writes', async () => {
    mockMe({ roles: ['realm-admin'], managedRealms: ['acme'] });
    show();
    expect(
      await screen.findByRole('button', { name: 'Add trusted CA' }),
    ).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Clients' })).toHaveAttribute(
      'href',
      '/console/realms/acme/clients',
    );
    expect(await screen.findByText('Enabled')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Disable certificate authentication',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Trust server CAs' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Revoke certificate' }),
    ).toBeEnabled();
  });

  it('allows a viewer to inspect in Arabic and isolates left-to-right identifiers', async () => {
    await setLanguage('ar');
    mockMe({ roles: ['view-only'] });
    show();
    expect(
      await screen.findByRole('heading', { name: 'شهادات mTLS' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('CN=Root')).toHaveAttribute('dir', 'ltr');
    expect(await screen.findByText('لا توجد شهادات مُبطلة')).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'عرض التفاصيل' })).toBeEnabled();
  });

  it.each([
    [
      'Disable certificate authentication',
      'Enable certificate authentication',
      { mtlsClientAuthEnabled: false },
    ],
    [
      'Trust server CAs',
      'Stop trusting server CAs',
      { mtlsTrustGlobalAnchors: true },
    ],
  ] as const)(
    'confirms %s and sends only that switch',
    async (action, reverse, expected) => {
      const user = userEvent.setup();
      const patches = show();
      await user.click(await screen.findByRole('button', { name: action }));
      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent('acme');
      expect(patches).toEqual([]);
      await user.click(within(dialog).getByRole('button', { name: action }));
      expect(
        await screen.findByText('Realm mTLS settings updated.'),
      ).toBeInTheDocument();
      expect(
        await screen.findByRole('button', { name: reverse }),
      ).toBeEnabled();
      expect(patches).toEqual([expected]);
    },
  );
});
