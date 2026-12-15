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
  ])('registers a public client for %s', (uri) => {
    expect(register(uri)).toMatchObject({
      redirectUris: [uri],
      responseTypes: ['code'],
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      clientScopes: ['idenplane-mcp:read', 'idenplane-mcp:write'],
    });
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
    { token_endpoint_auth_method: 'client_secret_basic' },
    { grant_types: ['client_credentials'] },
    { grant_types: ['authorization_code'] },
    { grant_types: ['refresh_token'] },
    { response_types: ['token'] },
    { scope: 'openid idenplane-mcp:read' },
    { scope: 'admin' },
    { jwks_uri: 'https://example.org/keys' },
  ])('rejects unsuitable metadata %j', (extra) => {
    expect(() => register(callback, extra)).toThrow(RegistrationError);
  });

  it('assigns only the requested scopes', () => {
    expect(
      register(callback, { scope: 'idenplane-mcp:read' }).clientScopes,
    ).toEqual(['idenplane-mcp:read']);
  });

  it('refuses registration at the cap', () => {
    expect(() => checkMcpCapacity(499)).not.toThrow();
    expect(() => checkMcpCapacity(500)).toThrow(/500/);
  });
});
