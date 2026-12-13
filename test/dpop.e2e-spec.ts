import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
} from 'jose';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  PASSWORD,
  REDIRECT_URI,
  authorizeUrl,
  codeFrom,
  createClient,
  createUser,
} from './helpers/auth-flow';
import { forgetCachedRealm } from './helpers/realm-cache';

/**
 * RFC 9449 DPoP, end to end: proofs at the token endpoint, DPoP-bound access
 * and refresh tokens, `dpop_jkt` codes, UserInfo with the DPoP scheme,
 * introspection, `requireDpopBoundTokens` and server nonces.
 */

const REALM = 'e2e-dpop';
const BASE = process.env['BASE_URL'] ?? 'http://localhost:3000';
const PROTOCOL = `/realms/${REALM}/protocol/openid-connect`;
const TOKEN_URL = `${BASE}${PROTOCOL}/token`;
const USERINFO_URL = `${BASE}${PROTOCOL}/userinfo`;

interface DpopKey {
  privateKey: CryptoKey;
  jwk: JWK;
  jkt: string;
}

async function newKey(alg = 'ES256'): Promise<DpopKey> {
  const { publicKey, privateKey } = await generateKeyPair(alg);
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, jkt: await calculateJwkThumbprint(jwk) };
}

/** A proof for one request; every claim can be changed. */
async function proof(
  key: DpopKey,
  htm: string,
  htu: string,
  claims: Record<string, unknown> = {},
): Promise<string> {
  return new SignJWT({
    jti: randomUUID(),
    htm,
    htu,
    iat: Math.floor(Date.now() / 1000),
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk })
    .sign(key.privateKey);
}

const ath = (accessToken: string) =>
  createHash('sha256').update(accessToken).digest('base64url');

/** The payload of a JWT, unverified. */
const claimsOf = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));

describe('DPoP, RFC 9449 (e2e)', () => {
  let ctx: TestContext;
  let app: INestApplication<App>;
  let seeded: SeededRealm;
  let userSeq = 0;

  const http = () => request(app.getHttpServer());

  const token = (form: Record<string, string>, dpop?: string) => {
    const req = http().post(`${PROTOCOL}/token`).type('form');
    if (dpop !== undefined) req.set('DPoP', dpop);
    return req.send(form);
  };

  const clientCredentials = (dpop?: string, clientId = 'test-client') =>
    token(
      {
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: 'test-client-secret',
      },
      dpop,
    );

  /** /auth → the login page → the form, as a browser; returns the code. */
  async function signIn(params: Record<string, string>): Promise<string> {
    const browser = new Browser(app);
    const user = await createUser(
      ctx.prisma,
      seeded.realm.id,
      `dpop-user-${++userSeq}`,
    );
    const auth = await browser.get(authorizeUrl(REALM, params));
    expect(auth.status).toBe(302);
    const page = await browser.get(auth.headers['location'] as string);
    expect(page.status).toBe(200);
    const form: Record<string, string> = {
      username: user.username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    };
    for (const m of page.text.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      if (m[1] !== '_csrf') form[m[1]] = m[2].replaceAll('&#x3D;', '=');
    }
    const res = await browser.post(`/realms/${REALM}/login`, form);
    return codeFrom(res.headers['location'] as string);
  }

  /** A PKCE pair. */
  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    return { verifier, challenge };
  };

  /** The code flow of the public client `spa`, with PKCE. */
  async function spaCode(extra: Record<string, string> = {}) {
    const { verifier, challenge } = pkce();
    const code = await signIn({
      client_id: 'spa',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      ...extra,
    });
    return {
      code,
      form: {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: 'spa',
        code_verifier: verifier,
      },
    };
  }

  const userinfo = (
    accessToken: string,
    scheme: 'DPoP' | 'Bearer',
    dpop?: string,
  ) => {
    const req = http()
      .get(`${PROTOCOL}/userinfo`)
      .set('Authorization', `${scheme} ${accessToken}`);
    if (dpop !== undefined) req.set('DPoP', dpop);
    return req;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await createClient(ctx.prisma, seeded.realm.id, 'spa', {
      clientType: 'PUBLIC',
      clientSecret: null,
      grantTypes: ['authorization_code', 'refresh_token'],
    });
    await createClient(ctx.prisma, seeded.realm.id, 'dpop-required', {
      grantTypes: ['client_credentials'],
      requireDpopBoundTokens: true,
    });
  }, 60_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('advertises dpop_signing_alg_values_supported', async () => {
    const res = await http()
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(res.body.dpop_signing_alg_values_supported).toEqual(
      expect.arrayContaining(['ES256', 'EdDSA', 'RS256', 'PS256']),
    );
    expect(res.body.dpop_signing_alg_values_supported).not.toContain('none');
  });

  describe('code + PKCE with DPoP, then UserInfo with DPoP', () => {
    let key: DpopKey;
    let accessToken: string;
    let refreshToken: string;

    beforeAll(async () => {
      key = await newKey();
      const { form } = await spaCode();
      const res = await token(form, await proof(key, 'POST', TOKEN_URL));
      expect(res.status).toBe(200);
      expect(res.body.token_type).toBe('DPoP');
      accessToken = res.body.access_token;
      refreshToken = res.body.refresh_token;
    });

    it('binds the access token to the key (cnf.jkt)', () => {
      expect(claimsOf(accessToken).cnf).toEqual({ jkt: key.jkt });
    });

    it('answers UserInfo for the DPoP scheme with a proof of the key', async () => {
      const res = await userinfo(
        accessToken,
        'DPoP',
        await proof(key, 'GET', USERINFO_URL, { ath: ath(accessToken) }),
      );
      expect(res.status).toBe(200);
      expect(res.body.sub).toBe(claimsOf(accessToken).sub);
    });

    it('refuses the bound token used as a Bearer token', async () => {
      const res = await userinfo(accessToken, 'Bearer');
      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toMatch(
        /^DPoP error="invalid_token".*algs="/,
      );
    });

    it('refuses a proof with the wrong ath', async () => {
      const res = await userinfo(
        accessToken,
        'DPoP',
        await proof(key, 'GET', USERINFO_URL, { ath: ath('another-token') }),
      );
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('invalid_dpop_proof');
      expect(res.headers['www-authenticate']).toMatch(
        /^DPoP error="invalid_dpop_proof"/,
      );
    });

    it('refuses a proof signed with another key', async () => {
      const other = await newKey();
      const res = await userinfo(
        accessToken,
        'DPoP',
        await proof(other, 'GET', USERINFO_URL, { ath: ath(accessToken) }),
      );
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('invalid_dpop_proof');
    });

    it('refuses a public client’s refresh with another key, then refreshes with the same one', async () => {
      const other = await newKey();
      const refused = await token(
        {
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: 'spa',
        },
        await proof(other, 'POST', TOKEN_URL),
      );
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('invalid_grant');

      const refreshed = await token(
        {
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: 'spa',
        },
        await proof(key, 'POST', TOKEN_URL),
      );
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.token_type).toBe('DPoP');
      expect(claimsOf(refreshed.body.access_token).cnf).toEqual({
        jkt: key.jkt,
      });
    });

    it('accepts a rotated refresh token in the window only with its original DPoP key', async () => {
      const env = 'REFRESH_TOKEN_REUSE_GRACE_SECONDS';
      const previous = process.env[env];
      process.env[env] = '60';
      try {
        const { form } = await spaCode();
        const first = await token(form, await proof(key, 'POST', TOKEN_URL));
        expect(first.status).toBe(200);
        const data = {
          grant_type: 'refresh_token',
          refresh_token: first.body.refresh_token as string,
          client_id: 'spa',
        };
        const rotate = await token(data, await proof(key, 'POST', TOKEN_URL));
        expect(rotate.status).toBe(200);
        const refused = await token(
          data,
          await proof(await newKey(), 'POST', TOKEN_URL),
        );
        expect(refused.status).toBe(400);
        expect(refused.body.error).toBe('invalid_grant');
        const retry = await token(data, await proof(key, 'POST', TOKEN_URL));
        expect(retry.status).toBe(200);
        expect(retry.body.refresh_token).not.toBe(rotate.body.refresh_token);
        expect(claimsOf(retry.body.access_token).cnf).toEqual({ jkt: key.jkt });
      } finally {
        if (previous === undefined) delete process.env[env];
        else process.env[env] = previous;
      }
    });
  });

  describe('proof checks at the token endpoint', () => {
    let key: DpopKey;

    beforeAll(async () => {
      key = await newKey();
    });

    const refused = async (dpop: string) => {
      const res = await clientCredentials(dpop);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_dpop_proof');
      return res;
    };

    it('refuses a proof for another URI', async () => {
      await refused(await proof(key, 'POST', `${BASE}${PROTOCOL}/userinfo`));
    });

    it('refuses a proof for another method', async () => {
      await refused(await proof(key, 'GET', TOKEN_URL));
    });

    it('refuses a replayed proof', async () => {
      const once = await proof(key, 'POST', TOKEN_URL);
      expect((await clientCredentials(once)).status).toBe(200);
      await refused(once);
    });

    it('refuses an old proof', async () => {
      await refused(
        await proof(key, 'POST', TOKEN_URL, {
          iat: Math.floor(Date.now() / 1000) - 3600,
        }),
      );
    });
  });

  describe('client credentials with DPoP', () => {
    let key: DpopKey;
    let accessToken: string;

    beforeAll(async () => {
      key = await newKey();
      const res = await clientCredentials(await proof(key, 'POST', TOKEN_URL));
      expect(res.status).toBe(200);
      expect(res.body.token_type).toBe('DPoP');
      accessToken = res.body.access_token;
    });

    it('binds the token to the key', () => {
      expect(claimsOf(accessToken).cnf).toEqual({ jkt: key.jkt });
    });

    it('shows cnf.jkt and token_type at introspection', async () => {
      const res = await http()
        .post(`${PROTOCOL}/token/introspect`)
        .type('form')
        .send({
          token: accessToken,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);
      expect(res.body).toMatchObject({
        active: true,
        token_type: 'DPoP',
        cnf: { jkt: key.jkt },
      });
    });

    it('still issues a Bearer token without a proof', async () => {
      const res = await clientCredentials();
      expect(res.status).toBe(200);
      expect(res.body.token_type).toBe('Bearer');
      expect(claimsOf(res.body.access_token).cnf).toBeUndefined();
    });
  });

  describe('dpop_jkt on the authorization request (§10)', () => {
    it('binds the code: a proof of another key is refused', async () => {
      const key = await newKey();
      const other = await newKey();
      const { form } = await spaCode({ dpop_jkt: key.jkt });
      const res = await token(form, await proof(other, 'POST', TOKEN_URL));
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_grant');
    });

    it('redeems the code with a proof of the key', async () => {
      const key = await newKey();
      const { form } = await spaCode({ dpop_jkt: key.jkt });
      const res = await token(form, await proof(key, 'POST', TOKEN_URL));
      expect(res.status).toBe(200);
      expect(claimsOf(res.body.access_token).cnf).toEqual({ jkt: key.jkt });
    });
  });

  describe('requireDpopBoundTokens (§5.2)', () => {
    it('refuses a token request without a proof', async () => {
      const res = await clientCredentials(undefined, 'dpop-required');
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_dpop_proof');
    });

    it('issues a DPoP-bound token with one', async () => {
      const key = await newKey();
      const res = await clientCredentials(
        await proof(key, 'POST', TOKEN_URL),
        'dpop-required',
      );
      expect(res.status).toBe(200);
      expect(res.body.token_type).toBe('DPoP');
    });

    it('is set and read through the admin API', async () => {
      const res = await http()
        .get(`/admin/realms/${REALM}/clients`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(200);
      const list = (res.body.data ?? res.body) as Array<{
        clientId: string;
        requireDpopBoundTokens: boolean;
      }>;
      expect(
        list.find((c) => c.clientId === 'dpop-required')
          ?.requireDpopBoundTokens,
      ).toBe(true);
    });
  });

  describe('server nonces (§8)', () => {
    afterAll(async () => {
      const realm = await ctx.prisma.realm.update({
        where: { id: seeded.realm.id },
        data: { dpopNonceRequired: false },
      });
      await forgetCachedRealm(realm);
    });

    it('asks for a nonce, then accepts a proof carrying it', async () => {
      const realm = await ctx.prisma.realm.update({
        where: { id: seeded.realm.id },
        data: { dpopNonceRequired: true },
      });
      await forgetCachedRealm(realm);
      const key = await newKey();

      const first = await clientCredentials(
        await proof(key, 'POST', TOKEN_URL),
      );
      expect(first.status).toBe(400);
      expect(first.body.error).toBe('use_dpop_nonce');
      const nonce = first.headers['dpop-nonce'];
      expect(nonce).toEqual(expect.any(String));

      const second = await clientCredentials(
        await proof(key, 'POST', TOKEN_URL, { nonce }),
      );
      expect(second.status).toBe(200);
      expect(second.body.token_type).toBe('DPoP');
      expect(second.headers['dpop-nonce']).toEqual(expect.any(String));
    });
  });
});
