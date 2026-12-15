import { mcpSettings } from './mcp-config.js';

describe('MCP startup settings', () => {
  const saved = process.env;
  beforeEach(() => {
    process.env = {
      ...saved,
      NODE_ENV: 'production',
      MCP_REMOTE_ENABLED: 'true',
      MCP_SERVER_CLIENT_SECRET: 'a'.repeat(32),
      MCP_PUBLIC_URL: 'https://auth.example.org/mcp',
    };
  });
  afterEach(() => {
    process.env = saved;
  });

  it.each([
    '',
    'http://auth.example.org/mcp',
    'https://example.org/#fragment',
    'invalid',
  ])('rejects resource %p', (url) => {
    process.env['MCP_PUBLIC_URL'] = url;
    expect(mcpSettings).toThrow(/MCP_PUBLIC_URL/);
  });
  it.each([
    '',
    'x'.repeat(31),
    'REPLACE_ME_WITH_A_STRONG_RANDOM_SECRET',
    'dev-admin-key-change-in-production',
  ])('rejects missing or insecure secrets (%#)', (secret) => {
    process.env['MCP_SERVER_CLIENT_SECRET'] = secret;
    expect(mcpSettings).toThrow(/MCP_SERVER_CLIENT_SECRET/);
  });
  it('allows local HTTP during development and validates the lifetime', () => {
    process.env['NODE_ENV'] = 'development';
    process.env['MCP_PUBLIC_URL'] = 'http://localhost:3000/mcp';
    expect(mcpSettings()?.resource).toBe('http://localhost:3000/mcp');
    process.env['MCP_ACCESS_TOKEN_TTL'] = '0';
    expect(mcpSettings).toThrow(/TTL/);
  });
  it('ignores missing settings until explicitly enabled', () => {
    delete process.env['MCP_PUBLIC_URL'];
    delete process.env['MCP_REMOTE_ENABLED'];
    expect(mcpSettings()).toBeNull();
    process.env['MCP_REMOTE_ENABLED'] = 'TRUE';
    expect(mcpSettings()).toBeNull();
  });
});
