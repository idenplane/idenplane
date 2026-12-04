import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string | null = null;

/**
 * The directory this process writes the themes of enabled theme plugins
 * to (PluginThemeService), one sub-directory per theme. Created on first
 * use, once per process: every instance (and every cluster worker) writes
 * its own copy from the plugin it loaded, so nothing is shared between
 * them and no instance reads another's half-written files. The view
 * engine and the `/themes` static route serve from it (main.ts).
 */
export function pluginThemesRoot(): string {
  root ??= mkdtempSync(join(tmpdir(), 'idenplane-plugin-themes-'));
  return root;
}
