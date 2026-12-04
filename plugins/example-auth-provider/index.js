/**
 * Example Auth-Provider Plugin
 *
 * A custom step for authentication flows: after an earlier step identified
 * the user, it asks for a shared "site code" and accepts the one in the
 * plugin's stored configuration (siteCode) or in EXAMPLE_SITE_CODE. A
 * demonstration of the contract only: a real plugin would ask a token
 * server, a hardware token or a directory.
 *
 * Use it in a flow as { "type": "plugin", "config": { "plugin": "example-auth-provider" } }
 * after an identifying step (password, passkey...).
 */
const { timingSafeEqual, createHash } = require('crypto');

const digest = (value) => createHash('sha256').update(String(value)).digest();

/** @type {import('../../src/plugins/plugin.interface').AuthProviderPlugin} */
const plugin = {
  name: 'example-auth-provider',
  version: '1.0.0',
  description: 'A flow step that asks for a site code (demonstration).',
  type: 'auth-provider',

  /** The heading of the step's page. */
  displayName: 'Site code',

  /** The inputs of the step's page; only these reach authenticate(). */
  fields: [
    { name: 'code', label: 'Site code', type: 'password', autocomplete: 'off' },
  ],

  /**
   * @param {Record<string, string>} credentials  The declared fields.
   * @param {string} realm  The realm's name.
   * @param {import('../../src/plugins/plugin.interface').AuthProviderRequest} request
   * @returns {Promise<import('../../src/plugins/plugin.interface').AuthResult>}
   */
  async authenticate(credentials, realm, request) {
    // This step does not identify anyone: it needs an earlier step.
    if (!request.user) {
      return { success: false, error: 'no user identified before this step' };
    }
    const expected = request.config.siteCode ?? process.env.EXAMPLE_SITE_CODE;
    if (typeof expected !== 'string' || !expected) {
      // Not configured: refuse rather than accept anything.
      return {
        success: false,
        locked: true,
        error: 'siteCode is not configured',
      };
    }
    const ok = timingSafeEqual(digest(credentials.code), digest(expected));
    return ok
      ? { success: true, userId: request.user.id }
      : {
          success: false,
          error: `wrong site code for ${request.user.username} in ${realm}`,
        };
  },
};

module.exports = plugin;
module.exports.default = plugin;
module.exports.plugin = plugin;
