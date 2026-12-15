import {
  checkMcpCapacity,
  validateMcpRegistration,
} from './mcp-registration.js';
import { RegistrationError } from './client-registration-policy.js';

describe('MCP registration', () => {
  const env = process.env;
  const register = (uri: string, extra: Record<string, unknown> = {}) =>
    validateMcpRegistration({ redirect_uris: [uri], ...extra });
  const callback = 'https://claude.ai/api/mcp/auth_callback';
  beforeEach(() => {
    process.env = { ...env };
    delete process.env['MCP_REDIRECT_HOSTS'];
  });
  afterEach(() => {
    process.env = env;
  });

  it.each([
    callback,
    'https://claude.com/cb',
    'http://localhost:4712/cb',
    'http://127.0.0.1:1945/cb',
    'http://[::1]:28104/cb',
  ])('defaults to a public client with auth method none for %s', (uri) => {
    expect(register(uri)).toMatchObject({
      redirectUris: [uri],
      responseTypes: ['code'],
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      clientScopes: ['idenplane-mcp:read', 'idenplane-mcp:write'],
    });
  });

  it.each(['none', 'client_secret_post', 'client_secret_basic'])(
    'accepts the requested auth method %s',
    (method) => {
      expect(
        register(callback, { token_endpoint_auth_method: method })
          .tokenEndpointAuthMethod,
      ).toBe(method);
    },
  );

  it.each([
    'private_key_jwt',
    'client_secret_jwt',
    'tls_client_auth',
    'self_signed_tls_client_auth',
  ])('refuses the auth method %s', (method) => {
    expect(() =>
      register(callback, { token_endpoint_auth_method: method }),
    ).toThrow(/token_endpoint_auth_method .* is not allowed/);
  });

  it.each([
    'http://claude.ai/cb',
    'https://claude.ai.example/cb',
    'https://app.claude.ai/cb',
    'https://claude.ai@other.test/cb',
    'https://claude.ai/*',
    'http://localhost.test/cb',
    'custom://localhost/cb',
  ])('refuses %s', (uri) =>
    expect(() => register(uri)).toThrow(RegistrationError),
  );

  it('only accepts subdomains on an explicit wildcard and always permits loopback', () => {
    process.env['MCP_REDIRECT_HOSTS'] = ' ai.example.org, *.apps.example.org ';
    expect(() => register('https://app.apps.example.org/cb')).not.toThrow();
    expect(() => register('https://apps.example.org/cb')).toThrow(
      RegistrationError,
    );
    expect(() => register(callback)).toThrow(RegistrationError);
    expect(() => register('http://localhost:51212/cb')).not.toThrow();
  });

  it.each([
    { token_endpoint_auth_method: null },
    { grant_types: ['client_credentials'] },
    { grant_types: ['authorization_code'] },
    { grant_types: ['refresh_token'] },
    { response_types: ['token'] },
    { scope: ['openid'] },
    { jwks_uri: 'https://example.org/keys' },
    { dpop_bound_access_tokens: true },
    { require_signed_request_object: true },
  ])('rejects unsuitable metadata %j', (extra) => {
    expect(() => register(callback, extra)).toThrow(RegistrationError);
  });

  it('narrows discovery scopes and remembers offline_access only in metadata', () => {
    expect(
      register(callback, {
        scope:
          'openid profile offline_access idenplane-mcp:read idenplane-mcp:write',
      }),
    ).toMatchObject({
      clientScopes: ['idenplane-mcp:read', 'idenplane-mcp:write'],
      metadata: {
        scope: 'idenplane-mcp:read idenplane-mcp:write offline_access',
      },
    });
  });

  it('offers both optional MCP scopes when only openid was requested', () => {
    expect(register(callback, { scope: 'openid' })).toMatchObject({
      clientScopes: ['idenplane-mcp:read', 'idenplane-mcp:write'],
      metadata: { scope: 'idenplane-mcp:read idenplane-mcp:write' },
    });
  });

  it('drops unknown and built-in scopes without widening a read registration', () => {
    expect(
      register(callback, {
        scope: 'roles email orders:read idenplane-mcp:read openid',
      }),
    ).toMatchObject({
      clientScopes: ['idenplane-mcp:read'],
      metadata: { scope: 'idenplane-mcp:read' },
    });
  });

  it('refuses registration at the cap', () => {
    expect(() => checkMcpCapacity(499)).not.toThrow();
    expect(() => checkMcpCapacity(500)).toThrow(/500/);
  });
});
