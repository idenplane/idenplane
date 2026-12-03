/**
 * Example Theme Plugin
 *
 * Provides the theme "example-teal": the default theme with a teal primary
 * colour, a stylesheet and other button labels. Realms select it like any
 * theme (loginTheme / accountTheme / emailTheme) once the plugin is enabled.
 *
 * The files are inlined in this entry file, so the integrity hash that pins
 * the plugin when it is enabled covers them too.
 */

/** @type {import('../../src/plugins/plugin.interface').ThemePlugin} */
const plugin = {
  name: 'example-theme',
  version: '1.0.0',
  description: 'A teal variant of the default theme (demonstration).',
  type: 'theme',
  themeName: 'example-teal',

  getTheme() {
    return {
      displayName: 'Example Teal',
      description: 'The default theme in teal',
      parent: 'idenplane',
      colors: { primaryColor: '#0f766e' },
      css: { login: ['css/teal.css'], account: ['css/teal.css'] },
      files: {
        'login/resources/css/teal.css':
          '.auth-card { border-top: 4px solid #0f766e; }\n',
        'account/resources/css/teal.css':
          '.auth-card { border-top: 4px solid #0f766e; }\n',
        // Only the keys it changes; the rest come from "idenplane".
        'login/messages/messages_en.properties': 'loginSignIn=Continue\n',
      },
    };
  },
};

module.exports = plugin;
module.exports.default = plugin;
module.exports.plugin = plugin;
