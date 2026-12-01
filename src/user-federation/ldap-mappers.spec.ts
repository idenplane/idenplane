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
