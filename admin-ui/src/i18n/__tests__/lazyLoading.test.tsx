import { Suspense } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { screen } from '@testing-library/react';

// Each test imports a fresh copy of the runtime (vi.resetModules): what is
// loaded is module state, and setupTests.ts preloads every English namespace.
type I18n = typeof import('..');
type Core = typeof import('../core');
let i18n: I18n;
let core: Core;

beforeEach(async () => {
  vi.resetModules();
  core = await import('../core');
  i18n = await import('..');
  core.resetI18nForTests();
});

describe('lazy loading', () => {
  it('bundles only the shell namespaces', () => {
    expect([...core.SHELL_NAMESPACES].sort()).toEqual(
      core.allNamespaces().filter((ns) => core.isBundledNamespace(ns)),
    );
    expect(core.isBundledNamespace('clients')).toBe(false);
    expect(core.isNamespaceLoaded('layout', 'en')).toBe(true);
    expect(core.isNamespaceLoaded('clients', 'en')).toBe(false);
  });

  it('fetches Arabic only when it is chosen', async () => {
    expect(core.isLanguageLoaded('ar')).toBe(false);
    // Before Arabic is loaded, an Arabic lookup falls back to English.
    expect(core.translate('common', 'actions.save', undefined, 'ar')).toBe('Save');

    await core.setLanguage('ar');

    expect(core.isLanguageLoaded('ar')).toBe(true);
    expect(core.translate('common', 'actions.save')).toBe('حفظ');
  });

  it("fetches an area's namespace when a component first uses it, suspending meanwhile", async () => {
    function AreaTitle() {
      const { lang } = i18n.useT('clients');
      return <p>ready in {lang}</p>;
    }
    // Rendered as in the browser, outside act(): React retries the suspended
    // component by itself once the namespace has loaded.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      root.render(
        <Suspense fallback={<p>loading strings</p>}>
          <AreaTitle />
        </Suspense>,
      );
      expect(await screen.findByText('loading strings')).toBeInTheDocument();
      expect(await screen.findByText('ready in en')).toBeInTheDocument();
      expect(core.isNamespaceLoaded('clients', 'en')).toBe(true);
    } finally {
      root.unmount();
      container.remove();
      env.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
  });

  it('loads a namespace once, however often it is asked for', async () => {
    const first = core.loadNamespace('users', 'ar');
    expect(core.loadNamespace('users', 'ar')).toBe(first);
    await first;
    expect(core.isNamespaceLoaded('users', 'ar')).toBe(true);
    expect(core.isNamespaceLoaded('users', 'en')).toBe(true);
  });

  it('switching language also fetches the namespaces already in use', async () => {
    await core.loadNamespace('groups', 'en');
    await core.setLanguage('ar');
    expect(core.isNamespaceLoaded('groups', 'ar')).toBe(true);
    expect(core.isNamespaceLoaded('roles', 'ar')).toBe(false);
  });
});
