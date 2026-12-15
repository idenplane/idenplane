import { InvalidScopeError } from '../scopes/scope-names.js';
import {
  actClaim,
  exchangedLifetime,
  exchangedScopes,
  hasRoleClaims,
  intersectRoles,
  rolesOfToken,
  tokenIsForClient,
} from './token-exchange.js';

describe('token exchange rules', () => {
  describe('exchangedScopes', () => {
    it("keeps the subject token's scopes when none are requested", () => {
      expect(exchangedScopes('openid email', undefined)).toEqual([
        'openid',
        'email',
      ]);
      expect(exchangedScopes(undefined, undefined)).toEqual([]);
      expect(exchangedScopes(42, '')).toEqual([]);
    });

    it('narrows to the requested scopes', () => {
      expect(
        exchangedScopes('openid email orders:read', 'orders:read'),
      ).toEqual(['orders:read']);
    });

    it('never adds a scope', () => {
      expect(() => exchangedScopes('openid', 'openid orders:write')).toThrow(
        InvalidScopeError,
      );
      try {
        exchangedScopes('openid', 'orders:write admin');
      } catch (err) {
        expect((err as InvalidScopeError).scopes).toEqual([
          'orders:write',
          'admin',
        ]);
      }
    });
  });

  describe('roles', () => {
    it('reads the role claims of a token, ignoring malformed parts', () => {
      expect(
        rolesOfToken({
          realm_access: { roles: ['a', 7, 'b'] },
          resource_access: {
            api: { roles: ['read'] },
            empty: { roles: [] },
            bad: null,
          },
        }),
      ).toEqual({
        realmRoles: ['a', 'b'],
        resourceAccess: { api: { roles: ['read'] } },
      });
      expect(rolesOfToken({ resource_access: ['x'] })).toEqual({
        realmRoles: [],
        resourceAccess: {},
      });
    });

    it('knows whether a token carries roles', () => {
      expect(hasRoleClaims({ realm_access: { roles: [] } })).toBe(true);
      expect(hasRoleClaims({ resource_access: {} })).toBe(true);
      expect(hasRoleClaims({ scope: 'openid' })).toBe(false);
    });

    it('keeps the roles both the token and the user have', () => {
      expect(
        intersectRoles(
          {
            realmRoles: ['user', 'removed'],
            resourceAccess: {
              api: { roles: ['read', 'write'] },
              gone: { roles: ['x'] },
            },
          },
          {
            realmRoles: ['user', 'admin'],
            resourceAccess: {
              api: { roles: ['read', 'delete'] },
              other: { roles: ['y'] },
            },
          },
        ),
      ).toEqual({
        realmRoles: ['user'],
        resourceAccess: { api: { roles: ['read'] } },
      });
    });
  });

  it('knows whom a token is for', () => {
    expect(tokenIsForClient({ azp: 'web' }, 'web')).toBe(true);
    expect(tokenIsForClient({ aud: 'web' }, 'web')).toBe(true);
    expect(tokenIsForClient({ aud: ['api', 'web'] }, 'web')).toBe(true);
    expect(tokenIsForClient({ aud: ['api'], azp: 'spa' }, 'web')).toBe(false);
    expect(tokenIsForClient({}, 'web')).toBe(false);
  });

  describe('actClaim', () => {
    it('is absent without an actor or an earlier one', () => {
      expect(actClaim({}, null)).toBeUndefined();
      expect(actClaim({ act: 'nonsense' }, null)).toBeUndefined();
    });

    it("keeps the subject token's actor", () => {
      expect(actClaim({ act: { sub: 'a' } }, null)).toEqual({ sub: 'a' });
    });

    it('names the actor and nests the earlier one', () => {
      expect(actClaim({ act: { sub: 'a' } }, { sub: 'b', azp: 'job' })).toEqual(
        { sub: 'b', client_id: 'job', act: { sub: 'a' } },
      );
      expect(actClaim({}, { sub: 'b' })).toEqual({ sub: 'b' });
    });
  });

  it('never outlives the subject token', () => {
    expect(exchangedLifetime(300, undefined, 1000)).toBe(300);
    expect(exchangedLifetime(300, 2000, 1000)).toBe(300);
    expect(exchangedLifetime(300, 1100, 1000)).toBe(100);
    expect(exchangedLifetime(300, 900, 1000)).toBe(0);
  });

  it('matches the RFC 8707 resource in aud, never in azp alone', () => {
    const uri = 'https://auth.example.com/mcp';
    expect(tokenIsForClient({ aud: ['another', uri] }, 'server', uri)).toBe(
      true,
    );
    expect(tokenIsForClient({ aud: uri }, 'server', uri)).toBe(true);
    expect(tokenIsForClient({ azp: uri }, 'server', uri)).toBe(false);
    expect(tokenIsForClient({ aud: uri }, 'server')).toBe(false);
  });
});
