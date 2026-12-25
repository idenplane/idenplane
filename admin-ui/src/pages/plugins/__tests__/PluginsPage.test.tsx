import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import PluginsPage from '../PluginsPage';

const list = '/admin/plugins';
const configPath = list + '/:name/config';
const plugin = { name: 'event logger', version: '1.0', enabled: false };
const button = (name: string) => screen.getByRole('button', { name });
const confirm = (name = 'Confirm') =>
  within(screen.getByRole('alertdialog')).getByRole('button', { name });

function delayed() {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { pending, finish };
}

async function configure() {
  render(<PluginsPage />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Configure' }));
  return user;
}

describe('Plugins', () => {
  beforeEach(() => {
    server.use(
      http.get(list, () => HttpResponse.json([plugin])),
      http.get(configPath, () => HttpResponse.json({ config: {} })),
    );
  });
  afterEach(resetI18nForTests);

  it('shows loading, a retry and a genuine empty list', async () => {
    let reads = 0;
    server.use(
      http.get(list, () =>
        ++reads === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json([]),
      ),
    );
    render(<PluginsPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading plugins');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Try again' }),
    );
    expect(await screen.findByText('No plugins installed.')).toBeVisible();
  });

  it('retries the configuration read and shows the current JSON without announcing its values', async () => {
    let reads = 0;
    server.use(
      http.get(configPath, () =>
        ++reads === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json({ config: { region: 'private-value' } }),
      ),
    );
    const user = await configure();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    const input = await screen.findByRole('textbox', {
      name: 'Configuration (JSON)',
    });
    expect(input).toHaveValue(
      JSON.stringify({ region: 'private-value' }, null, 2),
    );
    expect(input).toHaveAccessibleDescription(/Keep secrets out/);
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(button('Cancel'));
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('hides the editor if the plugin was removed', async () => {
    server.use(
      http.get(configPath, () => new HttpResponse(null, { status: 404 })),
    );
    await configure();
    expect(
      await screen.findByText('This plugin is no longer installed.'),
    ).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps a draft on transient refresh failure and hides it when access is lost', async () => {
    const { queryClient } = render(<PluginsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Configure' }),
    );
    const input = await screen.findByRole('textbox');
    fireEvent.change(input, { target: { value: '{"region":"east"}' } });
    const key = ['plugins', plugin.name, 'config'];
    server.use(
      http.get(configPath, () => new HttpResponse(null, { status: 500 })),
    );
    await queryClient.invalidateQueries({ queryKey: key });
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(input).toHaveValue('{"region":"east"}');
    server.use(
      http.get(configPath, () => new HttpResponse(null, { status: 403 })),
    );
    await userEvent.click(button('Try again'));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('keeps bad JSON, arrays, scalars, null and oversized objects local and focuses the error', async () => {
    const user = await configure();
    const input = await screen.findByRole('textbox');
    expect(input).toHaveValue('{}');
    for (const value of [
      '{',
      '[]',
      'false',
      'null',
      '{"x":"' + 'م'.repeat(8192) + '"}',
    ]) {
      fireEvent.change(input, { target: { value } });
      await user.click(button('Replace configuration'));
      expect(input).toHaveFocus();
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAccessibleDescription(
        value.length > 8192 ? /exceeds 16 KiB/ : /valid JSON object/,
      );
      expect(input).toHaveValue(value);
      expect(screen.queryByRole('alertdialog')).toBeNull();
    }
  });

  it('confirms a full replacement, sends it once and refreshes the plugin list', async () => {
    const { pending, finish } = delayed();
    const writes: unknown[] = [];
    let reads = 0;
    server.use(
      http.get(list, () => {
        reads++;
        return HttpResponse.json([plugin]);
      }),
      http.get(configPath, () => HttpResponse.json({ config: { old: true } })),
      http.put(configPath, async ({ request }) => {
        writes.push([new URL(request.url).pathname, await request.json()]);
        await pending;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = await configure();
    const input = await screen.findByRole('textbox');
    const config = { region: 'private-value', nested: [false, 42] };
    fireEvent.change(input, { target: { value: JSON.stringify(config) } });
    await user.click(button('Replace configuration'));
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(
      'private-value',
    );
    await user.click(confirm('Cancel'));
    expect(writes).toHaveLength(0);
    await user.click(button('Replace configuration'));
    const submit = confirm('Replace configuration');
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toBeDisabled());
    expect(input).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toHaveAttribute(
      'aria-busy',
      'true',
    );
    finish();
    expect(
      await screen.findByText('Plugin configuration saved.'),
    ).toBeVisible();
    expect(writes).toEqual([
      ['/admin/plugins/event%20logger/config', { config }],
    ]);
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('status')).not.toHaveTextContent('private-value');
  });

  it('retains the draft after a failed save and allows clearing with an empty object', async () => {
    const writes: unknown[] = [];
    server.use(
      http.put(configPath, async ({ request }) => {
        writes.push(await request.json());
        return writes.length === 1
          ? HttpResponse.json(
              { message: 'This region is unavailable.' },
              { status: 400 },
            )
          : new HttpResponse(null, { status: 204 });
      }),
    );
    const user = await configure();
    const input = await screen.findByRole('textbox');
    fireEvent.change(input, {
      target: { value: '{"region":"private-value"}' },
    });
    await user.click(button('Replace configuration'));
    await user.click(confirm('Replace configuration'));
    expect(await screen.findByRole('alert')).not.toHaveTextContent(
      'private-value',
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveAccessibleDescription(/This region is unavailable/);
    expect(input).toHaveValue('{"region":"private-value"}');
    fireEvent.change(input, { target: { value: '{}' } });
    await user.click(button('Replace configuration'));
    await user.click(confirm('Replace configuration'));
    expect(
      await screen.findByText('Plugin configuration saved.'),
    ).toBeVisible();
    expect(writes).toEqual([
      { config: { region: 'private-value' } },
      { config: {} },
    ]);
  });

  it('reports a completed save after navigation without announcing the submitted data', async () => {
    const { pending, finish } = delayed();
    server.use(
      http.put(configPath, async () => {
        await pending;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { rerender } = render(<PluginsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Configure' }));
    fireEvent.change(await screen.findByRole('textbox'), {
      target: { value: '{"region":"private-value"}' },
    });
    await user.click(button('Replace configuration'));
    await user.click(confirm('Replace configuration'));
    rerender(<main />);
    finish();
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Plugin configuration saved.',
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('private-value');
  });

  it('confirms both state changes and keeps the switch busy until the request finishes', async () => {
    let enabled = false;
    const { pending, finish } = delayed();
    server.use(
      http.get(list, () => HttpResponse.json([{ ...plugin, enabled }])),
      http.post(list + '/:name/enable', async () => {
        await pending;
        enabled = true;
        return HttpResponse.json({ ...plugin, enabled });
      }),
      http.post(list + '/:name/disable', () => {
        enabled = false;
        return HttpResponse.json({ ...plugin, enabled });
      }),
    );
    render(<PluginsPage />);
    const user = userEvent.setup();
    const toggle = await screen.findByRole('switch', {
      name: 'Enable event logger',
    });
    await user.click(toggle);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('approves');
    await user.click(confirm());
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'true'));
    finish();
    expect(await screen.findByText('Plugin enabled.')).toBeVisible();
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    await user.click(toggle);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Sign-in flows');
    await user.click(confirm());
    expect(await screen.findByText('Plugin disabled.')).toBeVisible();
    await waitFor(() =>
      expect(toggle).toHaveAttribute('aria-checked', 'false'),
    );
  });

  it('keeps a failed deletion in its dialog and reports successful retry', async () => {
    let attempts = 0;
    server.use(
      http.get(list, () => HttpResponse.json(attempts < 2 ? [plugin] : [])),
      http.delete(list + '/:name', () =>
        ++attempts === 1
          ? new HttpResponse(null, { status: 409 })
          : new HttpResponse(null, { status: 204 }),
      ),
    );
    render(<PluginsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(attempts).toBe(0);
    await user.click(confirm());
    expect(
      await within(screen.getByRole('alertdialog')).findByRole('alert'),
    ).toHaveTextContent(/conflicts/);
    await user.click(confirm());
    expect(await screen.findByText('Plugin uninstalled.')).toBeVisible();
    expect(await screen.findByText('No plugins installed.')).toBeVisible();
  });

  it('keeps the JSON field left-to-right in Arabic', async () => {
    await setLanguage('ar');
    render(<PluginsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'إعداد الإضافة' }),
    );
    expect(
      await screen.findByRole('textbox', { name: 'الإعدادات (JSON)' }),
    ).toHaveAttribute('dir', 'ltr');
  });
});
