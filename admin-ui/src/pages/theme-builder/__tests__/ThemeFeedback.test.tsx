import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import {
  DEFAULT_THEME_ASSETS,
  DEFAULT_THEME_COMPONENTS,
  DEFAULT_THEME_SETTINGS,
  DEFAULT_THEME_STYLES,
} from '../../../types/theme';
import ThemeBuilderPage from '../ThemeBuilderPage';
import ThemeVersionHistory from '../ThemeVersionHistory';

const path = '/admin/realms/example/themes/demo-theme-id';
const button = (name: string) => screen.getByRole('button', { name });
const confirm = (name: string) =>
  within(screen.getByRole('alertdialog')).getByRole('button', { name });

function openBuilder() {
  render(<ThemeBuilderPage />, {
    initialUrl: '/console/realms/example/theme-builder',
    routePattern: '/console/realms/:name/theme-builder',
  });
  return userEvent.setup();
}

describe('Theme Builder request feedback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports local file reads and download failures without exposing the file', async () => {
    const user = openBuilder();
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const theme = {
      styles: DEFAULT_THEME_STYLES,
      components: DEFAULT_THEME_COMPONENTS,
      assets: DEFAULT_THEME_ASSETS,
      settings: DEFAULT_THEME_SETTINGS,
    };
    const file = new File([JSON.stringify(theme)], 'local.json', {
      type: 'application/json',
    });
    fireEvent.change(input, { target: { files: [file] } });
    expect(button('Import Theme')).toBeDisabled();
    expect(
      await screen.findByText('Theme loaded into the editor.'),
    ).toBeVisible();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementationOnce(() => {
        throw new Error('private-value');
      })
      .mockImplementation(() => {});
    await user.click(button('Export Theme'));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not start the theme download.',
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('private-value');
    await user.click(button('Export Theme'));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Theme download started.',
    );
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('reports a failed local image read, successful preview and removal', async () => {
    const user = openBuilder();
    await user.click(button('Assets'));
    const input = screen.getByTestId('image-uploader-input-logo');
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(
      function (this: FileReader) {
        this.dispatchEvent(new Event('error'));
      },
    );
    const image = new File(['image'], 'logo.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [image] } });
    expect(input).toBeDisabled();
    expect(
      await screen.findByText(
        'Could not read the image.',
        {},
        { timeout: 3000 },
      ),
    ).toBeVisible();
    fireEvent.change(input, { target: { files: [image] } });
    expect(
      await screen.findByText('Image preview ready.', {}, { timeout: 3000 }),
    ).toBeVisible();
    await user.click(button('Remove image'));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Image removed from the preview.',
    );
  });

  it('keeps a failed save in the publish dialog and publishes only after a successful save', async () => {
    const requests: string[] = [];
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    server.use(
      http.put(path, () => {
        requests.push('save');
        return requests.length === 1
          ? new HttpResponse(null, { status: 400 })
          : HttpResponse.json({ version: 1 });
      }),
      http.post(path + '/publish', async () => {
        requests.push('publish');
        await pending;
        return HttpResponse.json({ version: 2 });
      }),
    );
    const user = openBuilder();
    await user.click(button('Publish'));
    expect(requests).toEqual([]);
    await user.click(confirm('Publish'));
    const dialog = screen.getByRole('alertdialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /Check the values/,
    );
    expect(requests).toEqual(['save']);
    const retry = confirm('Publish');
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(requests).toEqual(['save', 'save', 'publish']));
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    finish();
    expect(await screen.findByText('Theme published.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('offers retry after a failed history read, then shows the empty state', async () => {
    let reads = 0;
    server.use(
      http.get(path + '/versions', () =>
        ++reads === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json([]),
      ),
    );
    render(<ThemeVersionHistory realmName="example" themeId="demo-theme-id" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Loading version history',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Try again' }),
    );
    expect(await screen.findByText('No version history yet')).toBeVisible();
  });

  it('allows cancellation and retry of a restore and reloads history on success', async () => {
    let reads = 0;
    let restores = 0;
    server.use(
      http.get(path + '/versions', () => {
        reads++;
        return HttpResponse.json([
          { id: 'v2', version: 2, createdAt: new Date().toISOString() },
        ]);
      }),
      http.post(path + '/restore/2', () =>
        ++restores === 1
          ? new HttpResponse(null, { status: 404 })
          : HttpResponse.json({ version: 3 }),
      ),
    );
    const user = openBuilder();
    await user.click(button('History'));
    await user.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Restore version 2',
    );
    await user.click(confirm('Cancel'));
    expect(restores).toBe(0);
    await user.click(button('Restore'));
    await user.click(confirm('Restore'));
    expect(
      await within(screen.getByRole('alertdialog')).findByRole('alert'),
    ).toHaveTextContent(/not found/);
    await user.click(confirm('Restore'));
    expect(await screen.findByText('Theme version restored.')).toBeVisible();
    await waitFor(() => expect(reads).toBe(2));
  });
});
