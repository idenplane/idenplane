import {
  ORGANIZATION_MAPPER_TYPE,
  ORGANIZATION_SCOPE_DEFINITION,
  baseScopeName,
  isOrganizationScope,
  organizationClaimValue,
  requestedOrganizations,
} from './organization-scope.js';

describe('organization scope', () => {
  it.each([
    'organization',
    'organization:*',
    'organization:acme',
    'organization:acme-corp',
  ])('recognises %s', (scope) => {
    expect(isOrganizationScope(scope)).toBe(true);
    expect(baseScopeName(scope)).toBe('organization');
  });

  it.each([
    'organizations',
    'organization:',
    'organization:Acme',
    'organization:-acme',
    'organization:a',
    'organization:acme corp',
    'organization:acme:x',
    `organization:${'a'.repeat(65)}`,
    'xorganization',
  ])('does not recognise %s', (scope) => {
    expect(isOrganizationScope(scope)).toBe(false);
    expect(baseScopeName(scope)).toBe(scope);
  });

  it('leaves other scope names alone', () => {
    expect(baseScopeName('profile')).toBe('profile');
  });

  describe('requestedOrganizations', () => {
    it('is every organization for a plain organization, *, or none', () => {
      expect(requestedOrganizations(['openid', 'organization'])).toBe('all');
      expect(requestedOrganizations(['organization:*'])).toBe('all');
      expect(requestedOrganizations(['openid'])).toBe('all');
      expect(
        requestedOrganizations(['organization:acme', 'organization:*']),
      ).toBe('all');
    });

    it('narrows a plain organization (a default scope) to the aliases named', () => {
      expect(
        requestedOrganizations(['organization', 'organization:acme']),
      ).toEqual(['acme']);
    });

    it('is the aliases asked for, once each', () => {
      expect(
        requestedOrganizations([
          'openid',
          'organization:acme',
          'organization:beta',
          'organization:acme',
        ]),
      ).toEqual(['acme', 'beta']);
    });
  });

  describe('organizationClaimValue', () => {
    const orgs = [
      { id: 'id-a', alias: 'acme', name: 'Acme' },
      { id: 'id-b', alias: 'beta', name: 'Beta' },
    ];

    it('is a list of aliases by default (Keycloak format)', () => {
      expect(organizationClaimValue(orgs, {})).toEqual(['acme', 'beta']);
      expect(
        organizationClaimValue(orgs, { addOrganizationId: 'false' }),
      ).toEqual(['acme', 'beta']);
    });

    it('is keyed by alias with the id when addOrganizationId is on', () => {
      expect(
        organizationClaimValue(orgs, { addOrganizationId: 'true' }),
      ).toEqual({
        acme: { id: 'id-a' },
        beta: { id: 'id-b' },
      });
      expect(organizationClaimValue(orgs, { addOrganizationId: true })).toEqual(
        {
          acme: { id: 'id-a' },
          beta: { id: 'id-b' },
        },
      );
    });

    it('adds the name for addOrganizationAttributes', () => {
      expect(
        organizationClaimValue(orgs, {
          addOrganizationId: 'true',
          addOrganizationAttributes: 'true',
        }),
      ).toEqual({
        acme: { id: 'id-a', name: 'Acme' },
        beta: { id: 'id-b', name: 'Beta' },
      });
      expect(
        organizationClaimValue(orgs, { addOrganizationAttributes: 'true' }),
      ).toEqual({ acme: { name: 'Acme' }, beta: { name: 'Beta' } });
    });

    it('is undefined without organizations, so the claim is left out', () => {
      expect(organizationClaimValue([], {})).toBeUndefined();
      expect(
        organizationClaimValue([], { addOrganizationId: 'true' }),
      ).toBeUndefined();
    });
  });

  it('defines the built-in scope with the Keycloak mapper, on for all three outputs', () => {
    expect(ORGANIZATION_SCOPE_DEFINITION.name).toBe('organization');
    expect(ORGANIZATION_SCOPE_DEFINITION.mappers).toEqual([
      expect.objectContaining({
        mapperType: ORGANIZATION_MAPPER_TYPE,
        config: expect.objectContaining({
          'claim.name': 'organization',
          'access.token.claim': 'true',
          'id.token.claim': 'true',
          'userinfo.token.claim': 'true',
        }),
      }),
    ]);
  });
});
