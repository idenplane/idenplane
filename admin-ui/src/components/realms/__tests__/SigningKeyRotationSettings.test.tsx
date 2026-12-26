import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import SigningKeyRotationSettings from '../SigningKeyRotationSettings';
import { formatDateTime } from '../../../i18n';

describe('SigningKeyRotationSettings', () => {
  it('seeds the settings from the realm and shows what the schedule does next', async () => {
    render(
      <SigningKeyRotationSettings
        realm={makeRealm({
          name: 'acme',
          signingKeyRotationDays: 90,
          signingKeyPrePublishHours: 24,
          signingKeyRetainDays: 0,
        })}
      />,
    );
    expect(screen.getByLabelText('Rotate every (days)')).toHaveValue(90);
    expect(screen.getByLabelText('Publish ahead (hours)')).toHaveValue(24);
    expect(screen.getByLabelText('Keep replaced keys (days)')).toHaveValue(0);
    expect(
      await screen.findByText(/31 days for this realm/),
    ).toBeInTheDocument();
    expect(screen.getByTestId('next-publish').textContent).toBe(
      formatDateTime('2027-02-25T10:00:00.000Z'),
    );
    expect(screen.getByTestId('next-activation').textContent).toBe(
      formatDateTime('2027-02-26T10:00:00.000Z'),
    );
  });

  it('saves only the rotation settings', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(body));
      }),
    );
    const user = userEvent.setup();
    render(
      <SigningKeyRotationSettings
        realm={makeRealm({ name: 'acme', signingKeyRotationDays: 0 })}
      />,
    );
    const days = screen.getByLabelText('Rotate every (days)');
    await user.clear(days);
    await user.type(days, '30');
    await user.click(
      screen.getByRole('button', { name: 'Save rotation settings' }),
    );
    expect(
      await screen.findByText('Rotation schedule saved.'),
    ).toBeInTheDocument();
    expect(body).toEqual({
      signingKeyRotationDays: 30,
      signingKeyPrePublishHours: 24,
      signingKeyRetainDays: 0,
    });
  });

  it('shows the server refusing settings it cannot keep', async () => {
    server.use(
      http.put('/admin/realms/:name', () =>
        HttpResponse.json(
          {
            message:
              'signingKeyPrePublishHours (24) must be shorter than the rotation period',
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    render(
      <SigningKeyRotationSettings
        realm={makeRealm({ name: 'acme', signingKeyRotationDays: 1 })}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Save rotation settings' }),
    );
    expect(
      await screen.findByText(/must be shorter than the rotation period/),
    ).toBeInTheDocument();
  });

  it('says so when rotation is off', async () => {
    server.use(
      http.get('/admin/realms/:name/keys/rotation', () =>
        HttpResponse.json({
          rotationDays: 0,
          prePublishHours: 24,
          retainDays: 0,
          effectiveRetainDays: 31,
          nextPublishAt: null,
          nextActivationAt: null,
          retiresAt: {},
        }),
      ),
    );
    render(
      <SigningKeyRotationSettings
        realm={makeRealm({ name: 'acme', signingKeyRotationDays: 0 })}
      />,
    );
    expect(await screen.findByText('Rotation is off')).toBeInTheDocument();
    expect(screen.getByText('Until retired by hand')).toBeInTheDocument();
  });

  it('can retry loading the schedule without losing the configured values', async () => {
    server.use(
      http.get(
        '/admin/realms/:name/keys/rotation',
        () => HttpResponse.json({}, { status: 503 }),
        { once: true },
      ),
    );
    render(
      <SigningKeyRotationSettings
        realm={makeRealm({ signingKeyRotationDays: 60 })}
      />,
    );
    expect(
      await screen.findByText('Could not load the rotation schedule.'),
    ).toBeVisible();
    expect(screen.getByLabelText('Rotate every (days)')).toHaveValue(60);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('next-publish')).toBeVisible();
  });
});
