import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  calculateJwkThumbprint,
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  SignJWT,
  type JSONWebKeySet,
  type JWK,
} from 'jose';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { CacheBusService } from '../src/cache/cache-bus.service';
import { forgetCachedRealm } from './helpers/realm-cache';

/**
 * The three 0.29.0 features on one request: a pushed authorization request
 * (RFC 9126) with `dpop_jkt` binds the code to a DPoP key (RFC 9449 §10),
 * and the tokens are DPoP-bound and signed with the client's ES256 and
 * EdDSA algorithms, failing closed when the chosen key is missing.
 */

const REALM = 'e2e-par-dpop-signing';
const BASE = process.env['BASE_URL'] ?? 'http://localhost:3000';
const PROTOCOL = `/realms/${REALM}/protocol/openid-connect`;
const TOKEN_URL = `${BASE}${PROTOCOL}/token`;
const PAR_URL = `${BASE}${PROTOCOL}/ext/par/request`;
const USERINFO_URL = `${BASE}${PROTOCOL}/userinfo`;
const REDIRECT_URI = 'http://localhost:3000/callback';
const CLIENT = 'par-dpop-spa';

interface DpopKey {
  privateKey: CryptoKey;
  jwk: JWK;
  jkt: string;
}

async function newKey(): Promise<DpopKey> {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, jkt: await calculateJwkThumbprint(jwk) };
}

function proof(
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

/** OIDC Core 3.3.2.11: the left half of the hash, base64url. */
const halfHash = (value: string, hash: string) => {
  const digest = createHash(hash).update(value).digest();
  return digest.subarray(0, digest.length / 2).toString('base64url');
};

describe('PAR, DPoP and ES256/EdDSA signing together (e2e)', () => {
  let ctx: TestContext;
  let app: INestApplication<App>;
  let seeded: SeededRealm;

  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) =>
    r.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const eventually = async <T>(check: () => Promise<T>, ms = 5000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      try {
        return await check();
      } catch (err) {
        if (Date.now() > deadline) throw err;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  };

  /**
   * Pushes a request of the public client, with PKCE (and a DPoP proof when
   * given); returns the verifier.
   */
  async function push(extra: Record<string, string> = {}, dpop?: string) {
    const verifier = randomBytes(32).toString('base64url');
    const req = http().post(`${PROTOCOL}/ext/par/request`).type('form');
    if (dpop !== undefined) req.set('DPoP', dpop);
    const res = await req.send({
      client_id: CLIENT,
      response_type: 'code',
      redirect_uri: REDIRECT_URI,
      scope: 'openid',
      state: 'par-dpop-state',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...extra,
    });
    return { res, verifier };
  }

  /**
   * The browser part: the authorization endpoint with the request_uri, the
   * login page, and the sign-in form (whose hidden parameters `change` may
   * alter). Returns where the sign-in sent the browser.
   */
  async function signIn(
    requestUri: string,
    change: (form: Record<string, string>) => void = () => {},
  ): Promise<string> {
    const browser = new Browser(app);
    const auth = await browser.get(
      `${PROTOCOL}/auth?${new URLSearchParams({ client_id: CLIENT, request_uri: requestUri }).toString()}`,
    );
    expect(auth.status).toBe(302);
    const login = auth.headers['location'] as string;
    expect(login).toContain(`/realms/${REALM}/login?`);
    const page = await browser.get(login);
    expect(page.status).toBe(200);
    const form: Record<string, string> = {
      ...Object.fromEntries(new URL(login, BASE).searchParams),
      username: 'testuser',
      password: 'TestPassword123!',
      _csrf: csrfFrom(page.text),
    };
    change(form);
    const res = await browser.post(`/realms/${REALM}/login`, form);
    return String(res.headers['location'] ?? '');
  }

  /** PAR with dpop_jkt, then the sign-in; the code and its PKCE verifier. */
  async function pushedCode(dpopJkt: string) {
    return codeFor(await push({ dpop_jkt: dpopJkt }));
  }

  /** The sign-in for a pushed request; the code and its PKCE verifier. */
  async function codeFor({
    res,
    verifier,
  }: {
    res: request.Response;
    verifier: string;
  }) {
    expect(res.status).toBe(201);
    const location = await signIn(res.body.request_uri as string);
    const code = new URL(location).searchParams.get('code');
    expect(code).toBeTruthy();
    return {
      grant_type: 'authorization_code',
      code: code!,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT,
      code_verifier: verifier,
    };
  }

  const token = (form: Record<string, string>, dpop?: string) => {
    const req = http().post(`${PROTOCOL}/token`).type('form');
    if (dpop !== undefined) req.set('DPoP', dpop);
    return req.send(form);
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    const bus = app.get(CacheBusService);
    await eventually(async () => expect(bus.isConnected()).toBe(true), 10_000);
    for (const algorithm of ['ES256', 'EdDSA']) {
      await admin(
        http().post(`/admin/realms/${REALM}/keys/rotate`).send({ algorithm }),
      ).expect(200);
    }
    // A public client that requires PAR, with ES256 access tokens and
    // EdDSA ID tokens.
    await ctx.prisma.client.create({
      data: {
        realmId: seeded.realm.id,
        clientId: CLIENT,
        clientType: 'PUBLIC',
        enabled: true,
        redirectUris: [REDIRECT_URI],
        webOrigins: [],
        grantTypes: ['authorization_code', 'refresh_token'],
        requirePushedAuthorizationRequests: true,
        accessTokenSignedResponseAlg: 'ES256',
        idTokenSignedResponseAlg: 'EdDSA',
      },
    });
  }, 60_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('redeems a pushed dpop_jkt code with a proof of that key: DPoP-bound ES256 and EdDSA tokens', async () => {
    const key = await newKey();
    const form = await pushedCode(key.jkt);
    const res = await token(form, await proof(key, 'POST', TOKEN_URL));
    expect(res.status).toBe(200);
    expect(res.body.token_type).toBe('DPoP');

    const keySet = createLocalJWKSet(
      (await http().get(`${PROTOCOL}/certs`).expect(200)).body as JSONWebKeySet,
    );
    const accessToken = res.body.access_token as string;
    const idToken = res.body.id_token as string;
    // The access token: the client's ES256 key, and cnf.jkt of the proof's
    // key, which the new signing path keeps.
    expect(decodeProtectedHeader(accessToken).alg).toBe('ES256');
    const { payload } = await jwtVerify(accessToken, keySet, {
      algorithms: ['ES256'],
    });
    expect(payload['cnf']).toEqual({ jkt: key.jkt });
    // The ID token: EdDSA, so at_hash is SHA-512 (OIDC Core 3.3.2.11).
    expect(decodeProtectedHeader(idToken).alg).toBe('EdDSA');
    await jwtVerify(idToken, keySet, { algorithms: ['EdDSA'] });
    expect(decodeJwt(idToken)['at_hash']).toBe(halfHash(accessToken, 'sha512'));

    // UserInfo takes the bound token with the DPoP scheme and its proof.
    const ath = createHash('sha256').update(accessToken).digest('base64url');
    const userinfo = await http()
      .get(`${PROTOCOL}/userinfo`)
      .set('Authorization', `DPoP ${accessToken}`)
      .set('DPoP', await proof(key, 'GET', USERINFO_URL, { ath }));
    expect(userinfo.status).toBe(200);

    // The public client's refresh token is bound to the key too.
    const refreshForm = {
      grant_type: 'refresh_token',
      client_id: CLIENT,
      refresh_token: res.body.refresh_token as string,
    };
    const other = await newKey();
    const stolen = await token(
      refreshForm,
      await proof(other, 'POST', TOKEN_URL),
    );
    expect(stolen.status).toBe(400);
    expect(stolen.body.error).toBe('invalid_grant');
    const refreshed = await token(
      refreshForm,
      await proof(key, 'POST', TOKEN_URL),
    );
    expect(refreshed.status).toBe(200);
    expect(decodeProtectedHeader(refreshed.body.access_token).alg).toBe(
      'ES256',
    );
    expect(decodeJwt(refreshed.body.access_token)['cnf']).toEqual({
      jkt: key.jkt,
    });
  });

  it('refuses the code with a proof of another key, or without a proof', async () => {
    const key = await newKey();
    const other = await newKey();
    // A refused code is used up, so each case gets its own.
    const wrongKey = await token(
      await pushedCode(key.jkt),
      await proof(other, 'POST', TOKEN_URL),
    );
    expect(wrongKey.status).toBe(400);
    expect(wrongKey.body.error).toBe('invalid_grant');

    const noProof = await token(await pushedCode(key.jkt));
    expect(noProof.status).toBe(400);
    expect(noProof.body.error).toBe('invalid_grant');
  });

  it('issues no code when the sign-in changes or drops the pushed dpop_jkt', async () => {
    const key = await newKey();
    const other = await newKey();
    for (const change of [
      (form: Record<string, string>) => {
        form['dpop_jkt'] = other.jkt;
      },
      (form: Record<string, string>) => {
        delete form['dpop_jkt'];
      },
    ]) {
      const { res } = await push({ dpop_jkt: key.jkt });
      expect(res.status).toBe(201);
      const location = await signIn(res.body.request_uri as string, change);
      expect(location).not.toContain('code=');
    }
  });

  it('answers a malformed dpop_jkt at the PAR endpoint as RFC 9126 §2.3 JSON', async () => {
    const { res } = await push({ dpop_jkt: 'not-a-thumbprint' });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.error).toBe('invalid_request');
  });

  describe('a DPoP proof at the PAR endpoint (RFC 9449 §10.1)', () => {
    it('binds the code to the key of the proof: redeemed with a proof of that key only', async () => {
      const key = await newKey();
      const other = await newKey();

      // Without dpop_jkt: the proof alone binds the code.
      const bound = await codeFor(
        await push({}, await proof(key, 'POST', PAR_URL)),
      );
      const res = await token(bound, await proof(key, 'POST', TOKEN_URL));
      expect(res.status).toBe(200);
      expect(res.body.token_type).toBe('DPoP');
      expect(decodeJwt(res.body.access_token)['cnf']).toEqual({
        jkt: key.jkt,
      });

      // A refused code is used up, so each case gets its own.
      const wrongKey = await token(
        await codeFor(await push({}, await proof(key, 'POST', PAR_URL))),
        await proof(other, 'POST', TOKEN_URL),
      );
      expect(wrongKey.status).toBe(400);
      expect(wrongKey.body.error).toBe('invalid_grant');

      const noProof = await token(
        await codeFor(await push({}, await proof(key, 'POST', PAR_URL))),
      );
      expect(noProof.status).toBe(400);
      expect(noProof.body.error).toBe('invalid_grant');
    });

    it('takes dpop_jkt and a proof of the same key, and refuses them for different keys', async () => {
      const key = await newKey();
      const other = await newKey();

      const both = await codeFor(
        await push({ dpop_jkt: key.jkt }, await proof(key, 'POST', PAR_URL)),
      );
      const res = await token(both, await proof(key, 'POST', TOKEN_URL));
      expect(res.status).toBe(200);
      expect(res.body.token_type).toBe('DPoP');

      const { res: mismatch } = await push(
        { dpop_jkt: other.jkt },
        await proof(key, 'POST', PAR_URL),
      );
      expect(mismatch.status).toBe(400);
      expect(mismatch.headers['content-type']).toContain('application/json');
      expect(mismatch.body.error).toBe('invalid_dpop_proof');
    });

    it('refuses a proof for another URL, and a replayed proof', async () => {
      const key = await newKey();

      const { res: wrongHtu } = await push(
        {},
        await proof(key, 'POST', TOKEN_URL),
      );
      expect(wrongHtu.status).toBe(400);
      expect(wrongHtu.body.error).toBe('invalid_dpop_proof');

      const once = await proof(key, 'POST', PAR_URL);
      const { res: first } = await push({}, once);
      expect(first.status).toBe(201);
      const { res: replayed } = await push({}, once);
      expect(replayed.status).toBe(400);
      expect(replayed.body.error).toBe('invalid_dpop_proof');
    });

    it('asks for a nonce where the realm requires one, then accepts a proof carrying it', async () => {
      await forgetCachedRealm(
        await ctx.prisma.realm.update({
          where: { id: seeded.realm.id },
          data: { dpopNonceRequired: true },
        }),
      );
      try {
        const key = await newKey();
        const { res: first } = await push(
          {},
          await proof(key, 'POST', PAR_URL),
        );
        expect(first.status).toBe(400);
        expect(first.body.error).toBe('use_dpop_nonce');
        const nonce = first.headers['dpop-nonce'] as string;
        expect(nonce).toEqual(expect.any(String));

        const second = await push(
          {},
          await proof(key, 'POST', PAR_URL, { nonce }),
        );
        expect(second.res.status).toBe(201);
        expect(second.res.headers['dpop-nonce']).toEqual(expect.any(String));
        const form = await codeFor(second);

        const tokenRes = await token(
          form,
          await proof(key, 'POST', TOKEN_URL, {
            nonce: second.res.headers['dpop-nonce'] as string,
          }),
        );
        expect(tokenRes.status).toBe(200);
        expect(decodeJwt(tokenRes.body.access_token)['cnf']).toEqual({
          jkt: key.jkt,
        });
      } finally {
        await forgetCachedRealm(
          await ctx.prisma.realm.update({
            where: { id: seeded.realm.id },
            data: { dpopNonceRequired: false },
          }),
        );
      }
    });
  });

  it('fails closed with a DPoP proof too: server_error when the chosen key is missing', async () => {
    const realm = seeded.realm;
    await ctx.prisma.realmSigningKey.updateMany({
      where: { realmId: realm.id, algorithm: 'ES256' },
      data: { active: false },
    });
    try {
      await eventually(async () => {
        const key = await newKey();
        const form = await pushedCode(key.jkt);
        const res = await token(form, await proof(key, 'POST', TOKEN_URL));
        expect(res.status).toBe(500);
        expect(res.body.error).toBe('server_error');
      });
    } finally {
      await ctx.prisma.realmSigningKey.updateMany({
        where: { realmId: realm.id, algorithm: 'ES256' },
        data: { active: true },
      });
    }
  });
});
