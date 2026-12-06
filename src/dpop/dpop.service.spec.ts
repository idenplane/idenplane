import { createHmac } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { DpopProofError } from './dpop-proof.js';
import { DpopService } from './dpop.service.js';

const realm = { id: 'realm-1', name: 'acme' };
const PATH = '/realms/acme/protocol/openid-connect/token';

describe('DpopService', () => {
  let replay: { claimDpopProof: jest.Mock };
  let service: DpopService;
  const savedBaseUrl = process.env['BASE_URL'];

  beforeAll(() => {
    process.env['BASE_URL'] = 'https://id.example.com';
  });
  afterAll(() => {
    if (savedBaseUrl === undefined) delete process.env['BASE_URL'];
    else process.env['BASE_URL'] = savedBaseUrl;
  });

  beforeEach(() => {
    replay = { claimDpopProof: jest.fn().mockResolvedValue(true) };
    const crypto = {
      hmac: (purpose: string, data: string) =>
        createHmac('sha256', `key:${purpose}`).update(data).digest('hex'),
    };
    service = new DpopService(replay as never, crypto as never, {
      baseUrl: 'https://mtls.example.com',
    });
  });

  async function proof(claims: Record<string, unknown> = {}) {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    return new SignJWT({
      jti: 'jti-1',
      htm: 'POST',
      htu: `https://id.example.com${PATH}`,
      iat: Math.floor(Date.now() / 1000),
      ...claims,
    })
      .setProtectedHeader({
        alg: 'ES256',
        typ: 'dpop+jwt',
        jwk: await exportJWK(publicKey),
      })
      .sign(privateKey);
  }

  const verify = async (
    value: string,
    options: { requireNonce?: boolean } = {},
  ) =>
    service.verify(
      realm,
      { proof: value, method: 'POST' },
      { path: PATH, ...options },
    );

  it('checks the URI under BASE_URL and under MTLS_BASE_URL', () => {
    expect(service.endpointUrls(PATH)).toEqual([
      `https://id.example.com${PATH}`,
      `https://mtls.example.com${PATH}`,
    ]);
    expect(DpopService.protocolPath(realm, 'token')).toBe(PATH);
  });

  it('accepts a valid proof and claims its jti until the window ends', async () => {
    const verified = await verify(await proof());
    expect(replay.claimDpopProof).toHaveBeenCalledWith(
      verified.jkt,
      'jti-1',
      new Date((verified.iat + service.maxAgeSeconds) * 1000),
    );
  });

  it('refuses a replayed proof', async () => {
    replay.claimDpopProof.mockResolvedValue(false);
    const err = await verify(await proof()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DpopProofError);
    expect((err as DpopProofError).reason).toBe('replayed');
  });

  it('does not use up the jti of a proof it refuses', async () => {
    await verify(await proof({ htm: 'GET' })).catch(() => undefined);
    expect(replay.claimDpopProof).not.toHaveBeenCalled();
  });

  describe('server nonces (§8)', () => {
    it('asks for a nonce (use_dpop_nonce) when the realm requires one', async () => {
      const err = await verify(await proof(), { requireNonce: true }).catch(
        (e: unknown) => e,
      );
      expect((err as DpopProofError).code).toBe('use_dpop_nonce');
      expect(replay.claimDpopProof).not.toHaveBeenCalled();
    });

    it('accepts a proof with a nonce it issued', async () => {
      const nonce = service.issueNonce(realm);
      await expect(
        verify(await proof({ nonce }), { requireNonce: true }),
      ).resolves.toMatchObject({ nonce });
    });

    it('refuses a forged or stale nonce', async () => {
      const err = await verify(await proof({ nonce: 'abc.def' }), {
        requireNonce: true,
      }).catch((e: unknown) => e);
      expect((err as DpopProofError).code).toBe('use_dpop_nonce');
    });

    it('accepts the current and the previous period only', () => {
      const now = 1_800_000_000_000;
      const period = service.maxAgeSeconds * 1000;
      const nonce = service.issueNonce(realm, now);
      expect(service.isCurrentNonce(realm, nonce, now)).toBe(true);
      expect(service.isCurrentNonce(realm, nonce, now + period)).toBe(true);
      expect(service.isCurrentNonce(realm, nonce, now + 2 * period)).toBe(
        false,
      );
    });

    it('does not accept a nonce of another realm', () => {
      const nonce = service.issueNonce(realm);
      expect(service.isCurrentNonce({ id: 'realm-2' }, nonce)).toBe(false);
    });

    it('refuses what is not a nonce', () => {
      for (const value of ['', 'x', 'zz.', '.ab', 'a.b.c']) {
        expect(service.isCurrentNonce(realm, value)).toBe(false);
      }
    });
  });
});
