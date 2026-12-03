import {
  DEFAULT_MAPPERS,
  mapUserAttributes,
  parseGroupMapperConfig,
} from './ldap-mappers.js';

describe('LDAP mappers', () => {
  describe('mapUserAttributes', () => {
    const entry = {
      dn: 'uid=alice,dc=example',
      attributes: {
        mail: ['alice@example.test', 'alias@example.test'],
        givenname: ['Alice'],
        departmentnumber: ['42'],
      },
    };

    it('maps the default attributes like the former hard-coded mapping', () => {
      expect(mapUserAttributes(entry, DEFAULT_MAPPERS)).toEqual({
        fields: {
          email: 'alice@example.test',
          firstName: 'Alice',
          lastName: null,
        },
        custom: {},
      });
    });

    it('maps a value of spaces only (the filler of a required sn) to none', () => {
      expect(
        mapUserAttributes(
          { dn: 'uid=bob,dc=example', attributes: { sn: [' '] } },
          DEFAULT_MAPPERS,
        ).fields.lastName,
      ).toBeNull();
    });

    it('maps to custom attributes, matching LDAP names case-insensitively', () => {
      expect(
        mapUserAttributes(entry, [
          {
            name: 'dept',
            mapperType: 'user-attribute-ldap-mapper',
            ldapAttribute: 'departmentNumber',
            userAttribute: 'department',
            config: {},
          },
          {
            name: 'groups',
            mapperType: 'group-ldap-mapper',
            ldapAttribute: 'member',
            userAttribute: '',
            config: {},
          },
        ]),
      ).toEqual({ fields: {}, custom: { department: '42' } });
    });
  });

  describe('parseGroupMapperConfig', () => {
    it('checks nestedGroups', () => {
      const parse = (config: Record<string, unknown>) =>
        parseGroupMapperConfig({
          ldapAttribute: '',
          config: { groupsDn: 'ou=groups', ...config },
        });
      expect(parse({ nestedGroups: true }).config?.nestedGroups).toBe(true);
      expect(parse({ nestedGroups: 'yes' }).problems).toEqual([
        'config.nestedGroups must be true or false',
      ]);
      expect(
        parse({ nestedGroups: true, membershipAttrType: 'UID' }).problems,
      ).toEqual([
        'config.nestedGroups needs DN membership: a UID member cannot name a group',
      ]);
      expect(
        parse({
          nestedGroups: true,
          retrieveStrategy: 'memberOf',
          membershipAttrType: 'UID',
        }).problems,
      ).toEqual([]);
    });

    it('fills the defaults (groupOfNames, cn, member, DN)', () => {
      expect(
        parseGroupMapperConfig({
          ldapAttribute: '',
          config: { groupsDn: 'ou=groups,dc=example' },
        }),
      ).toEqual({
        problems: [],
        config: {
          groupsDn: 'ou=groups,dc=example',
          groupObjectClass: 'groupOfNames',
          groupNameLdapAttr: 'cn',
          groupsFilter: undefined,
          retrieveStrategy: 'member',
          membershipLdapAttr: 'member',
          membershipAttrType: 'DN',
          nestedGroups: false,
        },
      });
    });

    it('uses memberOf for the memberOf strategy', () => {
      expect(
        parseGroupMapperConfig({
          ldapAttribute: '',
          config: { groupsDn: 'ou=g', retrieveStrategy: 'memberOf' },
        }).config?.membershipLdapAttr,
      ).toBe('memberOf');
    });

    it('reports every problem', () => {
      expect(
        parseGroupMapperConfig({
          ldapAttribute: 'member',
          config: {
            retrieveStrategy: 'both',
            membershipAttrType: 'NAME',
            groupsFilter: 'cn=x',
            groupNameLdapAttr: 7,
          },
        }),
      ).toEqual({
        problems: [
          'config.groupsDn is required',
          'config.groupNameLdapAttr must be a string',
          'config.retrieveStrategy must be "member" or "memberOf"',
          'config.membershipAttrType must be "DN" or "UID"',
          'config.groupsFilter must be an LDAP filter in parentheses',
        ],
      });
    });
  });
});
