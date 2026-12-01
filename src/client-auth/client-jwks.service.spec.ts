jest.mock('../common/security/safe-http-client.js', () => ({
  safeGet: jest.fn(),
}));
import { exportJWK, generateKeyPair, type JWK } from 'jose';
import { safeGet } from '../common/security/safe-http-client.js';
import { ClientAssertionError } from './client-assertion.js';
import {
  CLIENT_JWKS_MIN_REFRESH_MS,
  CLIENT_JWKS_TTL_MS,
  ClientJwksService,
} from './client-jwks.service.js';

const JWKS_URL = 'https://app.example.com/jwks.json';
const header = { alg: 'RS256', kid: 'k1' };

describe('ClientJwksService', () => {
  let jwk: JWK;
  let service: ClientJwksService;
  let now: number;
  const get = safeGet as jest.Mock;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1' };
  });

  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({ keys: [jwk] }),
    });
    service = new ClientJwksService();
    now = 1_000_000;
    service.clock = () => now;
  });

  const remote = { clientId: 'c', jwks: null, jwksUri: JWKS_URL };

  async function rejection(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (err) {
      expect(err).toBeInstanceOf(ClientAssertionError);
      return (err as ClientAssertionError).rejection;
    }
    throw new Error('expected a rejection');
  }

  it('uses an inline key set, which cannot be refreshed', async () => {
    const resolver = service.resolverFor({
      clientId: 'c',
      jwks: { keys: [jwk] },
      jwksUri: null,
    });
    const { getKey, refreshable } = await resolver(false);
    expect(refreshable).toBe(false);
    await expect(getKey(header, undefined as never)).resolves.toBeDefined();
    expect(get).not.toHaveBeenCalled();
  });

  it('is no_keys for a client without keys or with a broken set', async () => {
    expect(
      await rejection(
        service.resolverFor({ clientId: 'c', jwks: null, jwksUri: null })(
          false,
        ),
      ),
    ).toBe('no_keys');
    expect(
      await rejection(
        service.resolverFor({
          clientId: 'c',
          jwks: { nope: 1 },
          jwksUri: null,
        })(false),
      ),
    ).toBe('no_keys');
  });

  it('fetches a jwks_uri through the SSRF-safe client, size-capped', async () => {
    const { refreshable } = await service.resolverFor(remote)(false);
    expect(refreshable).toBe(true);
    expect(get).toHaveBeenCalledWith(
      JWKS_URL,
      expect.objectContaining({ Accept: expect.stringContaining('json') }),
      expect.objectContaining({ maxBytes: 256 * 1024 }),
    );
  });

  it('caches the fetched set for the TTL', async () => {
    const resolver = service.resolverFor(remote);
    await resolver(false);
    now += CLIENT_JWKS_TTL_MS - 1;
    await resolver(false);
    expect(get).toHaveBeenCalledTimes(1);
    now += 2;
    await resolver(false);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('refetches on request, but at most every 30 seconds', async () => {
    const resolver = service.resolverFor(remote);
    await resolver(false);
    await resolver(true);
    expect(get).toHaveBeenCalledTimes(1);
    now += CLIENT_JWKS_MIN_REFRESH_MS;
    await resolver(true);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('shares one fetch between concurrent requests', async () => {
    const resolver = service.resolverFor(remote);
    await Promise.all([resolver(false), resolver(false), resolver(false)]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'an HTTP error',
      () => get.mockResolvedValue({ statusCode: 404, body: '' }),
    ],
    [
      'a body that is not JSON',
      () => get.mockResolvedValue({ statusCode: 200, body: '<html>' }),
    ],
    [
      'a body that is not a JWK Set',
      () => get.mockResolvedValue({ statusCode: 200, body: '{}' }),
    ],
    [
      'a blocked or failed request',
      () => get.mockRejectedValue(new Error('Delivery blocked')),
    ],
  ])(
    'is keys_unavailable for %s, and caches nothing',
    async (_label, arrange) => {
      arrange();
      const resolver = service.resolverFor(remote);
      expect(await rejection(resolver(false))).toBe('keys_unavailable');
      get.mockResolvedValue({
        statusCode: 200,
        body: JSON.stringify({ keys: [jwk] }),
      });
      await expect(resolver(false)).resolves.toBeDefined();
    },
  );
});
