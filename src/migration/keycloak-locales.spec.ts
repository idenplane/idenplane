import { keycloakLocales } from './keycloak-importer.service.js';
import type { KeycloakRealmExport } from './keycloak-types.js';

const realm = (over: Partial<KeycloakRealmExport>): KeycloakRealmExport => ({
  realm: 'kc',
  ...over,
});

describe('keycloakLocales', () => {
  it('keeps the bundled supported locales and the default', () => {
    expect(
      keycloakLocales(
        realm({
          internationalizationEnabled: true,
          supportedLocales: ['de', 'en', 'pt-BR', 'nl'],
          defaultLocale: 'de',
        }),
      ),
    ).toEqual({
      settings: { defaultLocale: 'de', supportedLocales: ['de', 'en', 'pt'] },
      dropped: ['nl'],
    });
  });

  it('gives a realm without internationalization its one language', () => {
    expect(
      keycloakLocales(realm({ internationalizationEnabled: false })),
    ).toEqual({
      settings: { defaultLocale: 'en', supportedLocales: ['en'] },
      dropped: [],
    });
    expect(
      keycloakLocales(
        realm({ internationalizationEnabled: false, defaultLocale: 'fr' }),
      ).settings,
    ).toEqual({ defaultLocale: 'fr', supportedLocales: ['fr'] });
  });

  it('leaves the defaults when the export says nothing', () => {
    expect(keycloakLocales(realm({}))).toEqual({ settings: {}, dropped: [] });
  });

  it('offers every bundled language when none of the realm locales is bundled', () => {
    expect(
      keycloakLocales(
        realm({ internationalizationEnabled: true, supportedLocales: ['nl'] }),
      ),
    ).toEqual({ settings: {}, dropped: ['nl'] });
  });
});
