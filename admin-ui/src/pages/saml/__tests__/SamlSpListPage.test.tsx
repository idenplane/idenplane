import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import SamlSpListPage from '../SamlSpListPage';

const list = '/admin/realms/test-realm/saml-service-providers';
const certificate = '/realms/test-realm/protocol/saml/certificate';
function renderList() {
  server.use(
    http.get(list, () => HttpResponse.json([])),
    http.get(`${certificate}/fingerprints`, () =>
      HttpResponse.json({ sha256: 'AA:BB', sha1: 'CC:DD' }),
    ),
  );
  render(<SamlSpListPage />, {
    initialUrl: '/console/realms/test-realm/saml-providers',
    routePattern: '/console/realms/:name/saml-providers',
  });
}

describe('SAML service provider list', () => {
  it('shows an empty list separately from fingerprints and handles a failed download before retrying', async () => {
    const download = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    try {
      server.use(
        http.get(certificate, () => new HttpResponse(null, { status: 503 }), {
          once: true,
        }),
        http.get(
          certificate,
          () =>
            HttpResponse.json(
              { message: 'Signing certificate unavailable.' },
              { status: 503 },
            ),
          { once: true },
        ),
        http.get(certificate, () => HttpResponse.text('PEM')),
      );
      const user = userEvent.setup();
      renderList();
      expect(
        await screen.findByText('No SAML service providers configured.'),
      ).toBeVisible();
      expect(await screen.findByText('AA:BB')).toBeVisible();
      const button = screen.getByRole('button', {
        name: /Download signing certificate/,
      });
      await user.click(button);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not download the signing certificate.',
      );
      await user.click(button);
      expect(
        await screen.findByText('Signing certificate unavailable.'),
      ).toBeVisible();
      expect(download).not.toHaveBeenCalled();
      await user.click(button);
      expect(
        await screen.findByText('Certificate download started.'),
      ).toBeVisible();
      expect(download).toHaveBeenCalledOnce();
    } finally {
      download.mockRestore();
    }
  });
});
