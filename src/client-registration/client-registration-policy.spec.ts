import { exportJWK, generateKeyPair, type JWK } from 'jose';
import {
  RegistrationError,
  isValidRedirectHostPattern,
  redirectHostAllowed,
  redirectUriProblem,
  registrationPolicyProblem,
  validateRegistration,
  type RegistrationPolicy,
} from './client-registration-policy.js';

const policy: RegistrationPolicy = {
  clientRegistrationGrantTypes: ['authorization_code', 'refresh_token'],
  clientRegistrationRedirectHosts: [
    'app.example.com',
    '*.apps.example.com',
    'localhost',
  ],
  clientRegistrationScopes: ['orders:read'],
  clientRegistrationAuthMethods: ['private_key_jwt', 'client_secret_basic'],
};
const realmScopes = new Set(['orders:read', 'orders:write']);

function refusal(body: unknown, p: RegistrationPolicy = policy) {
  try {
    validateRegistration(body, p, realmScopes);
  } catch (err) {
    expect(err).toBeInstanceOf(RegistrationError);
    return err as RegistrationError;
  }
  throw new Error('expected a refusal');
}

describe('dynamic client registration policy', () => {
  let jwk: JWK;

  beforeAll(async () => {
    const pair = await generateKeyPair('ES256', { extractable: true });
    jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1' };
  });

  describe('redirect host patterns', () => {
    it.each([
      'app.example.com',
      'localhost',
      '127.0.0.1',
      '[::1]',
      '::1',
      '*.example.com',
      'xn--bcher-kva.example',
    ])('accepts %s', (p) => expect(isValidRedirectHostPattern(p)).toBe(true));

    it.each([
      '*',
      '*.com',
      'a.*.example.com',
      'exa mple.com',
      '',
      7,
      'a'.repeat(300),
    ])('refuses %s', (p) => expect(isValidRedirectHostPattern(p)).toBe(false));

    it('matches exact hosts and subdomains of wildcard patterns', () => {
      const hosts = ['app.example.com', '*.apps.example.com', '[::1]'];
      expect(redirectHostAllowed('APP.example.com', hosts)).toBe(true);
      expect(redirectHostAllowed('a.apps.example.com', hosts)).toBe(true);
      expect(redirectHostAllowed('a.b.apps.example.com', hosts)).toBe(true);
      expect(redirectHostAllowed('apps.example.com', hosts)).toBe(false);
      expect(redirectHostAllowed('evilapps.example.com', hosts)).toBe(false);
      expect(redirectHostAllowed('[::1]', hosts)).toBe(true);
      expect(redirectHostAllowed('other.example.com', hosts)).toBe(false);
      expect(redirectHostAllowed('app.example.com', [])).toBe(false);
    });
  });

  describe('redirect URIs', () => {
    const hosts = policy.clientRegistrationRedirectHosts;
    it('accepts https, and http on a loopback host', () => {
      expect(
        redirectUriProblem('https://app.example.com/cb', hosts),
      ).toBeUndefined();
      expect(
        redirectUriProblem('http://localhost:8080/cb', hosts),
      ).toBeUndefined();
    });

    it.each([
      ['http://app.example.com/cb', 'https'],
      ['com.example.app:/cb', 'https'],
      ['https://app.example.com/cb#x', 'fragment'],
      ['https://app.example.com/*', 'wildcard'],
      ['https://user:pw@app.example.com/cb', 'user information'],
      ['not a uri', 'absolute'],
      ['https://evil.example.com/cb', 'not one this realm allows'],
      ['', 'non-empty'],
    ])('refuses %s', (uri, why) => {
      expect(redirectUriProblem(uri, hosts)).toContain(why);
    });

    it('says when the realm allows no redirect URIs at all', () => {
      expect(redirectUriProblem('https://app.example.com/cb', [])).toContain(
        'accepts no redirect URIs',
      );
    });

    it('refuses an overlong URI', () => {
      expect(
        redirectUriProblem(
          `https://app.example.com/${'a'.repeat(2048)}`,
          hosts,
        ),
      ).toContain('at most');
    });
  });

  describe('validateRegistration', () => {
    it('applies the RFC 7591 defaults to a minimal code client', () => {
      const r = validateRegistration(
        { redirect_uris: ['https://app.example.com/cb'] },
        policy,
        realmScopes,
      );
      expect(r).toMatchObject({
        clientName: null,
        grantTypes: ['authorization_code'],
        responseTypes: ['code'],
        tokenEndpointAuthMethod: 'client_secret_basic',
        // OIDC Dynamic Client Registration 1.0 §2: RS256 when left out.
        idTokenSignedResponseAlg: 'RS256',
        jwks: null,
        jwksUri: null,
        clientScopes: [],
      });
    });

    it('accepts the supported ID token signing algorithms', () => {
      for (const alg of [
        'RS256',
        'ES256',
        'EdDSA',
        'PS256',
        'PS384',
        'PS512',
      ]) {
        expect(
          validateRegistration(
            {
              redirect_uris: ['https://app.example.com/cb'],
              id_token_signed_response_alg: alg,
            },
            policy,
            realmScopes,
          ).idTokenSignedResponseAlg,
        ).toBe(alg);
      }
      for (const alg of ['none', 'HS256', 'RS384', 'ES384', 7]) {
        const err = refusal({
          redirect_uris: ['https://app.example.com/cb'],
          id_token_signed_response_alg: alg,
        });
        expect(err.code).toBe('invalid_client_metadata');
        expect(err.description).toMatch(/id_token_signed_response_alg/);
      }
    });

    it('keeps the metadata it only stores, and the realm scopes it gives', () => {
      const r = validateRegistration(
        {
          client_name: 'My App',
          redirect_uris: ['https://a.apps.example.com/cb'],
          post_logout_redirect_uris: ['https://app.example.com/bye'],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'private_key_jwt',
          jwks: { keys: [jwk] },
          scope: 'openid email orders:read',
          client_uri: 'https://app.example.com',
          logo_uri: 'https://app.example.com/logo.png',
          tos_uri: 'https://app.example.com/tos',
          policy_uri: 'https://app.example.com/privacy',
          contacts: ['ops@example.com'],
          software_id: 'abc',
          software_version: '1.0',
          unknown_member: 'ignored',
        },
        policy,
        realmScopes,
      );
      expect(r.clientName).toBe('My App');
      expect(r.clientScopes).toEqual(['orders:read']);
      expect(r.postLogoutRedirectUris).toEqual(['https://app.example.com/bye']);
      expect(r.metadata).toEqual({
        client_uri: 'https://app.example.com',
        logo_uri: 'https://app.example.com/logo.png',
        tos_uri: 'https://app.example.com/tos',
        policy_uri: 'https://app.example.com/privacy',
        contacts: ['ops@example.com'],
        software_id: 'abc',
        software_version: '1.0',
        scope: 'openid email orders:read',
        response_types: ['code'],
      });
    });

    it('takes require_pushed_authorization_requests (RFC 9126 §6), off by default', () => {
      const base = {
        redirect_uris: ['https://app.example.com/cb'],
        token_endpoint_auth_method: 'client_secret_basic',
      };
      const policyWithHost = {
        ...policy,
        clientRegistrationRedirectHosts: ['app.example.com'],
      };
      expect(
        validateRegistration(base, policyWithHost, realmScopes)
          .requirePushedAuthorizationRequests,
      ).toBe(false);
      expect(
        validateRegistration(
          { ...base, require_pushed_authorization_requests: true },
          policyWithHost,
          realmScopes,
        ).requirePushedAuthorizationRequests,
      ).toBe(true);
      expect(
        refusal(
          { ...base, require_pushed_authorization_requests: 'yes' },
          policyWithHost,
        ).code,
      ).toBe('invalid_client_metadata');
    });

    it('refuses a body that is not an object', () => {
      expect(refusal([]).code).toBe('invalid_client_metadata');
      expect(refusal(null).code).toBe('invalid_client_metadata');
    });

    it('refuses grant types outside the policy, password and token exchange above all', () => {
      for (const grant of [
        'client_credentials',
        'password',
        'urn:ietf:params:oauth:grant-type:token-exchange',
      ]) {
        const err = refusal({
          grant_types: [grant],
          token_endpoint_auth_method: 'client_secret_basic',
        });
        expect(err.code).toBe('invalid_client_metadata');
        expect(err.description).toContain(grant);
      }
      expect(refusal({ grant_types: [] }).code).toBe('invalid_client_metadata');
      expect(refusal({ grant_types: 'authorization_code' }).code).toBe(
        'invalid_client_metadata',
      );
    });

    it('accepts only the code response type, with its grant', () => {
      expect(
        refusal({
          redirect_uris: ['https://app.example.com/cb'],
          response_types: ['token'],
        }).description,
      ).toContain("only 'code'");
      const both = {
        ...policy,
        clientRegistrationGrantTypes: ['client_credentials'],
      };
      expect(
        refusal(
          { grant_types: ['client_credentials'], response_types: ['code'] },
          both,
        ).description,
      ).toContain('needs the authorization_code');
      expect(
        refusal({
          redirect_uris: ['https://app.example.com/cb'],
          response_types: [],
        }).description,
      ).toContain("needs the response_type 'code'");
    });

    it('needs a redirect URI for the code grant, on an allowed host', () => {
      expect(refusal({}).code).toBe('invalid_redirect_uri');
      const err = refusal({ redirect_uris: ['https://evil.example.com/cb'] });
      expect(err.code).toBe('invalid_redirect_uri');
      expect(
        refusal({ redirect_uris: ['http://app.example.com/cb'] }).code,
      ).toBe('invalid_redirect_uri');
      expect(
        refusal({ redirect_uris: 'https://app.example.com/cb' }).code,
      ).toBe('invalid_redirect_uri');
      expect(
        refusal({
          redirect_uris: ['https://app.example.com/cb'],
          post_logout_redirect_uris: ['https://evil.example.com/'],
        }).code,
      ).toBe('invalid_redirect_uri');
    });

    it('lets a client_credentials client register without redirect URIs', () => {
      const cc = {
        ...policy,
        clientRegistrationGrantTypes: ['client_credentials'],
        clientRegistrationRedirectHosts: [],
      };
      const r = validateRegistration(
        { grant_types: ['client_credentials'] },
        cc,
        realmScopes,
      );
      expect(r.responseTypes).toEqual([]);
      expect(r.redirectUris).toEqual([]);
    });

    it('allows only the policy’s auth methods; none makes a public client without client_credentials', () => {
      const base = { redirect_uris: ['https://app.example.com/cb'] };
      expect(
        refusal({ ...base, token_endpoint_auth_method: 'client_secret_post' })
          .description,
      ).toContain('not allowed');
      expect(
        refusal({ ...base, token_endpoint_auth_method: 'tls_client_auth' })
          .code,
      ).toBe('invalid_client_metadata');
      expect(
        refusal({ ...base, token_endpoint_auth_method: { x: 1 } }).code,
      ).toBe('invalid_client_metadata');
      const open = {
        ...policy,
        clientRegistrationGrantTypes: ['client_credentials'],
        clientRegistrationAuthMethods: ['none'],
      };
      expect(
        refusal(
          {
            grant_types: ['client_credentials'],
            token_endpoint_auth_method: 'none',
          },
          open,
        ).description,
      ).toContain('cannot use client_credentials');
    });

    it('keeps jwks and jwks_uri exclusive and requires a key source for private_key_jwt', () => {
      const base = {
        redirect_uris: ['https://app.example.com/cb'],
        token_endpoint_auth_method: 'private_key_jwt',
      };
      expect(
        refusal({
          ...base,
          jwks: { keys: [jwk] },
          jwks_uri: 'https://app.example.com/jwks',
        }).description,
      ).toContain('must not both');
      expect(refusal(base).description).toContain('needs jwks or jwks_uri');
      expect(refusal({ ...base, jwks: { keys: [] } }).code).toBe(
        'invalid_client_metadata',
      );
      expect(
        refusal({ ...base, jwks_uri: 'http://localhost/jwks' }).description,
      ).toContain('https');
      expect(
        validateRegistration(
          { ...base, jwks_uri: 'https://app.example.com/jwks' },
          policy,
          realmScopes,
        ).jwksUri,
      ).toBe('https://app.example.com/jwks');
    });

    it('allows a secret-authenticated client to require signed requests', () => {
      const base = { redirect_uris: ['https://app.example.com/cb'] };
      expect(
        validateRegistration(base, policy, realmScopes)
          .requireSignedRequestObject,
      ).toBe(false);
      expect(
        validateRegistration(
          {
            ...base,
            jwks: { keys: [jwk] },
            require_signed_request_object: true,
          },
          policy,
          realmScopes,
        ).requireSignedRequestObject,
      ).toBe(true);
      expect(
        validateRegistration(
          { ...base, require_signed_request_object: true },
          policy,
          realmScopes,
        ).requireSignedRequestObject,
      ).toBe(true);
      expect(
        refusal({ ...base, require_signed_request_object: 'yes' }).description,
      ).toContain('must be a boolean');
    });

    it('gives only the built-in scopes and the realm scopes the policy lists', () => {
      const base = { redirect_uris: ['https://app.example.com/cb'] };
      expect(refusal({ ...base, scope: 'orders:write' }).description).toContain(
        "'orders:write' is not available",
      );
      expect(refusal({ ...base, scope: 'unknown:scope' }).code).toBe(
        'invalid_client_metadata',
      );
      expect(refusal({ ...base, scope: ['openid'] }).code).toBe(
        'invalid_client_metadata',
      );
      expect(refusal({ ...base, scope: 'bad<scope>' }).description).toContain(
        'not a valid scope name',
      );
      // In the policy but not (any more) a scope of the realm.
      expect(
        refusal(
          { ...base, scope: 'gone:scope' },
          { ...policy, clientRegistrationScopes: ['gone:scope'] },
        ).description,
      ).toContain("'gone:scope' is not available");
    });

    it('checks the metadata it stores', () => {
      const base = { redirect_uris: ['https://app.example.com/cb'] };
      expect(
        refusal({ ...base, client_uri: 'http://app.example.com' }).description,
      ).toContain('client_uri must be an https URL');
      expect(refusal({ ...base, logo_uri: 'nope' }).code).toBe(
        'invalid_client_metadata',
      );
      expect(refusal({ ...base, tos_uri: 5 }).code).toBe(
        'invalid_client_metadata',
      );
      expect(
        refusal({ ...base, contacts: ['not-an-email'] }).description,
      ).toContain('email');
      expect(
        refusal({ ...base, client_name: 'x'.repeat(300) }).description,
      ).toContain('client_name');
      expect(refusal({ ...base, software_id: 3 }).code).toBe(
        'invalid_client_metadata',
      );
    });
  });

  describe('registrationPolicyProblem', () => {
    it('accepts the defaults and a full policy', () => {
      expect(registrationPolicyProblem({})).toBeUndefined();
      expect(registrationPolicyProblem(policy)).toBeUndefined();
    });

    it.each([
      [{ clientRegistrationGrantTypes: ['password'] }, 'password'],
      [
        { clientRegistrationAuthMethods: ['tls_client_auth'] },
        'tls_client_auth',
      ],
      [{ clientRegistrationRedirectHosts: ['*'] }, '*'],
      [{ clientRegistrationScopes: ['bad scope'] }, 'bad scope'],
      [{ clientRegistrationScopes: 'orders:read' }, 'must be an array'],
      [
        {
          clientRegistrationScopes: Array.from(
            { length: 101 },
            (_, i) => `s${i}`,
          ),
        },
        'at most 100',
      ],
    ])('refuses %j', (p, why) => {
      expect(
        registrationPolicyProblem(p as Partial<RegistrationPolicy>),
      ).toContain(why);
    });
  });
});
