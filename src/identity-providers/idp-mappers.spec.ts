import {
  checkIdpMapper,
  claimValues,
  mappedValue,
  mapperApplies,
} from './idp-mappers.js';

describe('idp-mappers', () => {
  describe('checkIdpMapper', () => {
    it('normalizes a role mapper and defaults the sync mode to FORCE', () => {
      expect(
        checkIdpMapper({
          name: ' eng ',
          mapperType: 'role',
          claim: 'groups',
          claimValue: 'engineering',
          target: 'developer',
        }),
      ).toEqual({
        ok: true,
        mapper: {
          name: 'eng',
          mapperType: 'role',
          syncMode: 'FORCE',
          claim: 'groups',
          claimValue: 'engineering',
          target: 'developer',
          targetClientId: null,
        },
      });
    });

    it('takes IMPORT, a client role and a hardcoded (claim-less) mapper', () => {
      const r = checkIdpMapper({
        name: 'all',
        mapperType: 'role',
        syncMode: 'IMPORT',
        target: 'viewer',
        targetClientId: 'my-app',
        claim: '',
      });
      expect(r).toMatchObject({
        ok: true,
        mapper: { syncMode: 'IMPORT', claim: null, targetClientId: 'my-app' },
      });
    });

    it.each([
      [{ mapperType: 'role', target: 'r' }, 'name is required'],
      [{ name: 'n', mapperType: 'script', target: 'r' }, 'mapperType must be'],
      [
        { name: 'n', mapperType: 'role', target: 'r', syncMode: 'LEGACY' },
        'syncMode must be',
      ],
      [{ name: 'n', mapperType: 'group' }, 'target is required'],
      [
        { name: 'n', mapperType: 'role', target: 'r', claimValue: 'x' },
        'claimValue needs a claim',
      ],
      [
        { name: 'n', mapperType: 'group', target: 'g', targetClientId: 'c' },
        'targetClientId is for role mappers only',
      ],
      [
        { name: 'n', mapperType: 'attribute', target: 'department' },
        'an attribute mapper needs a claim',
      ],
      [
        {
          name: 'n',
          mapperType: 'attribute',
          target: 'department',
          claim: 'dept',
          claimValue: 'x',
        },
        'claimValue is for role and group mappers only',
      ],
      [
        { name: 'n', mapperType: 'role', target: 'r', claim: 'x'.repeat(1025) },
        'claim must be at most 1024 characters',
      ],
      [{ name: 'n', mapperType: 'role', target: 7 }, 'target must be a string'],
    ])('refuses %j', (input, message) => {
      const r = checkIdpMapper(input as Record<string, unknown>);
      expect(r.ok).toBe(false);
      expect(r.ok ? [] : r.errors.join('\n')).toContain(message);
    });
  });

  describe('claimValues', () => {
    const claims = {
      groups: ['engineering', 'admins', 7, { nested: true }, null],
      department: 'R&D',
      active: true,
      empty: '',
      'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': [
        'b1c2',
      ],
      realm_access: { roles: ['offline_access', 'manager'] },
      profile: { address: { country: 'EG' } },
    };

    it('reads strings, scalars and lists of scalars', () => {
      expect(claimValues(claims, 'groups')).toEqual([
        'engineering',
        'admins',
        '7',
      ]);
      expect(claimValues(claims, 'department')).toEqual(['R&D']);
      expect(claimValues(claims, 'active')).toEqual(['true']);
      expect(claimValues(claims, 'empty')).toEqual([]);
      expect(claimValues(claims, 'missing')).toEqual([]);
      expect(claimValues(undefined, 'groups')).toEqual([]);
    });

    it('takes a name with dots as it is first (SAML attribute URIs)', () => {
      expect(
        claimValues(
          claims,
          'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
        ),
      ).toEqual(['b1c2']);
    });

    it('reads a nested claim by its dotted path; an object is not a value', () => {
      expect(claimValues(claims, 'realm_access.roles')).toEqual([
        'offline_access',
        'manager',
      ]);
      expect(claimValues(claims, 'profile.address.country')).toEqual(['EG']);
      expect(claimValues(claims, 'profile.address')).toEqual([]);
      expect(claimValues(claims, 'realm_access.missing')).toEqual([]);
      expect(claimValues(claims, 'groups.length')).toEqual([]);
    });

    it('never reads inherited properties', () => {
      expect(claimValues(claims, 'constructor')).toEqual([]);
      expect(claimValues(claims, 'department.length')).toEqual([]);
      expect(claimValues({}, '__proto__.polluted')).toEqual([]);
    });
  });

  describe('mapperApplies', () => {
    const claims = { groups: ['engineering'], tier: 'gold' };

    it('without a claim: always', () => {
      expect(mapperApplies({ claim: null, claimValue: null }, {})).toBe(true);
    });

    it('without a value: when the claim has any value', () => {
      expect(mapperApplies({ claim: 'tier', claimValue: null }, claims)).toBe(
        true,
      );
      expect(mapperApplies({ claim: 'other', claimValue: null }, claims)).toBe(
        false,
      );
    });

    it('with a value: when the claim is it or a list contains it (exact)', () => {
      const m = (claimValue: string) => ({ claim: 'groups', claimValue });
      expect(mapperApplies(m('engineering'), claims)).toBe(true);
      expect(mapperApplies(m('Engineering'), claims)).toBe(false);
      expect(mapperApplies(m('engineer'), claims)).toBe(false);
      expect(mapperApplies({ claim: 'tier', claimValue: 'gold' }, claims)).toBe(
        true,
      );
    });
  });

  describe('mappedValue', () => {
    it("is the claim's first value, cut to 1024 characters", () => {
      expect(mappedValue({ claim: 'd' }, { d: ['a', 'b'] })).toBe('a');
      expect(mappedValue({ claim: 'd' }, { d: 'x'.repeat(2000) })).toHaveLength(
        1024,
      );
      expect(mappedValue({ claim: 'd' }, {})).toBeUndefined();
      expect(mappedValue({ claim: null }, { d: 'a' })).toBeUndefined();
    });
  });
});
