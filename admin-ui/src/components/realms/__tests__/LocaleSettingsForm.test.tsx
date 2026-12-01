import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import LocaleSettingsForm from '../LocaleSettingsForm';

describe('LocaleSettingsForm', () => {
  it('seeds fields from the realm prop', () => {
    render(
      <LocaleSettingsForm
        realm={makeRealm({ defaultLocale: 'fr', supportedLocales: ['fr', 'de', 'ar'] })}
      />,
    );
    expect(screen.getByLabelText('Default Locale')).toHaveValue('fr');
    expect(screen.getByRole('checkbox', { name: 'Français' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Deutsch' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'العربية' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'English' })).not.toBeChecked();
  });

  it('says every language is offered when none is selected', () => {
    render(<LocaleSettingsForm realm={makeRealm({ supportedLocales: [] })} />);
    expect(screen.getByText('None selected: every language is offered.')).toBeInTheDocument();
  });

  it('submits only the locale fields and shows a success banner', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(
      <LocaleSettingsForm
        realm={makeRealm({ name: 'my-realm', defaultLocale: 'es', supportedLocales: ['es', 'en'] })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Locale settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toEqual({
      defaultLocale: 'es',
      supportedLocales: ['es', 'en'],
    });
  });

  it('saves the picked default and languages in bundled order', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(<LocaleSettingsForm realm={makeRealm({ defaultLocale: 'en', supportedLocales: [] })} />);

    await user.selectOptions(screen.getByLabelText('Default Locale'), 'ar');
    await user.click(screen.getByRole('checkbox', { name: 'العربية' }));
    await user.click(screen.getByRole('checkbox', { name: 'English' }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('Locale settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toEqual({ defaultLocale: 'ar', supportedLocales: ['en', 'ar'] });
  });
});
