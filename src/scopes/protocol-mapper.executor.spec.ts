import {
  ProtocolMapperExecutor,
  RESERVED_CLAIMS,
  accessTokenAudiences,
  hasGroupMembershipMapper,
  hasOrganizationMapper,
  mapperAppliesTo,
  withoutReservedClaims,
  type MapperContext,
} from './protocol-mapper.executor.js';
import type { ProtocolMapper } from '@prisma/client';
import { Logger } from '@nestjs/common';

describe('ProtocolMapperExecutor', () => {
  let executor: ProtocolMapperExecutor;
  const context: MapperContext = {
    userId: 'user-1',
    username: 'testuser',
    email: 'test@example.com',
    emailVerified: true,
    firstName: 'Test',
    lastName: 'User',
    realmRoles: ['admin', 'user'],
    resourceAccess: { 'my-client': { roles: ['client-role'] } },
  };

  beforeEach(() => {
    executor = new ProtocolMapperExecutor();
  });

  describe('oidc-usermodel-attribute-mapper', () => {
    it('should map username attribute to JWT claim', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-1',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'username-mapper',
        config: {
          'user.attribute': 'username',
          'claim.name': 'preferred_username',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        preferred_username: 'testuser',
      });
    });

    it('should map email attribute to JWT claim', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-2',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'email-mapper',
        config: {
          'user.attribute': 'email',
          'claim.name': 'email',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        email: 'test@example.com',
      });
    });

    it('should map emailVerified attribute to JWT claim', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-3',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'email-verified-mapper',
        config: {
          'user.attribute': 'emailVerified',
          'claim.name': 'email_verified',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        email_verified: true,
      });
    });

    it('should map firstName attribute to JWT claim', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-4',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'first-name-mapper',
        config: {
          'user.attribute': 'firstName',
          'claim.name': 'given_name',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        given_name: 'Test',
      });
    });

    it('should map lastName attribute to JWT claim', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-5',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'last-name-mapper',
        config: {
          'user.attribute': 'lastName',
          'claim.name': 'family_name',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        family_name: 'User',
      });
    });

    it('should not add claim when user attribute is null', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-6',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'email-mapper',
        config: {
          'user.attribute': 'email',
          'claim.name': 'email',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const contextWithNullEmail: MapperContext = {
        ...context,
        email: null,
      };

      const payload = {};
      executor.executeMappers([mapper], contextWithNullEmail, payload);

      expect(payload).toEqual({});
    });

    it('should not add claim when user.attribute is missing from config', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-7',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'invalid-mapper',
        config: {
          'claim.name': 'some_claim',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({});
    });

    it('should not add claim when claim.name is missing from config', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-8',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-usermodel-attribute-mapper',
        name: 'invalid-mapper',
        config: {
          'user.attribute': 'username',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({});
    });
  });

  describe('oidc-hardcoded-claim-mapper', () => {
    it('should add hardcoded string value to JWT', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-9',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-hardcoded-claim-mapper',
        name: 'hardcoded-mapper',
        config: {
          'claim.name': 'custom_claim',
          'claim.value': 'hardcoded-value',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        custom_claim: 'hardcoded-value',
      });
    });

    it('should add hardcoded empty string value to JWT', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-10',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-hardcoded-claim-mapper',
        name: 'hardcoded-empty-mapper',
        config: {
          'claim.name': 'empty_claim',
          'claim.value': '',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        empty_claim: '',
      });
    });

    it('should not add claim when claim.name is missing', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-11',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-hardcoded-claim-mapper',
        name: 'invalid-hardcoded-mapper',
        config: {
          'claim.value': 'some-value',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({});
    });

    it('should not add claim when claim.value is missing', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-12',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-hardcoded-claim-mapper',
        name: 'invalid-hardcoded-mapper',
        config: {
          'claim.name': 'some_claim',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({});
    });
  });

  describe('oidc-role-list-mapper', () => {
    it('should add realm roles to JWT with default claim name', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-13',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-role-list-mapper',
        name: 'role-mapper',
        config: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        realm_access: { roles: ['admin', 'user'] },
        resource_access: { 'my-client': { roles: ['client-role'] } },
      });
      const empty = { ...context, realmRoles: [], resourceAccess: {} };
      expect(executor.executeMappers([mapper], empty, {})).toEqual({
        realm_access: { roles: [] },
        resource_access: {},
      });
      expect(
        executor.executeMappers(
          [mapper],
          { ...empty, omitEmptyRoles: true },
          {},
        ),
      ).toEqual({});
    });

    it('should add realm roles with explicit realm_access claim name', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-14',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-role-list-mapper',
        name: 'role-mapper',
        config: {
          'claim.name': 'realm_access',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        realm_access: { roles: ['admin', 'user'] },
        resource_access: { 'my-client': { roles: ['client-role'] } },
      });
    });

    it.each([
      ['oidc-role-list-mapper', 'groups'],
      ['oidc-role-list-mapper', 'app.roles'],
      ['oidc-usermodel-realm-role-mapper', 'role_names'],
    ])('writes only flat realm roles for %s under %s', (mapperType, name) => {
      const mapper: ProtocolMapper = {
        id: 'mapper-15',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType,
        name: 'role-mapper',
        config: {
          'claim.name': name,
          'id.token.claim': 'true',
          'userinfo.token.claim': true,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      for (const target of ['access', 'id', 'userinfo'] as const) {
        expect(executor.executeMappers([mapper], context, {}, target)).toEqual({
          [name]: ['admin', 'user'],
        });
      }
      expect(
        executor.executeMappers([mapper], { ...context, realmRoles: [] }, {}),
      ).toEqual({ [name]: [] });
      expect(
        executor.executeMappers(
          [mapper],
          { ...context, realmRoles: [], omitEmptyRoles: true },
          {},
        ),
      ).toEqual({});
    });
  });

  describe('oidc-audience-mapper', () => {
    it('should add audience claim when payload is empty', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-16',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-audience-mapper',
        name: 'audience-mapper',
        config: {
          'included.client.audience': 'my-api',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        aud: 'my-api',
      });
    });

    it('should convert string audience to array when adding new audience', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-17',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-audience-mapper',
        name: 'audience-mapper',
        config: {
          'included.client.audience': 'my-api',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = { aud: 'existing-audience' };
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        aud: ['existing-audience', 'my-api'],
      });
    });

    it('should append to existing array audience', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-18',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-audience-mapper',
        name: 'audience-mapper',
        config: {
          'included.client.audience': 'my-api',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = { aud: ['audience-1', 'audience-2'] };
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        aud: ['audience-1', 'audience-2', 'my-api'],
      });
    });

    it('should not add audience when included.client.audience is missing', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-19',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-audience-mapper',
        name: 'invalid-audience-mapper',
        config: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({});
    });
  });

  describe('oidc-full-name-mapper', () => {
    it('should add full name from firstName and lastName', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-20',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-full-name-mapper',
        name: 'full-name-mapper',
        config: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = {};
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        name: 'Test User',
      });
    });

    it('should add only firstName when lastName is null', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-21',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-full-name-mapper',
        name: 'full-name-mapper',
        config: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const contextWithoutLastName: MapperContext = {
        ...context,
        lastName: null,
      };

      const payload = {};
      executor.executeMappers([mapper], contextWithoutLastName, payload);

      expect(payload).toEqual({
        name: 'Test',
      });
    });

    it('should add only lastName when firstName is null', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-22',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-full-name-mapper',
        name: 'full-name-mapper',
        config: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const contextWithoutFirstName: MapperContext = {
        ...context,
        firstName: null,
      };

      const payload = {};
      executor.executeMappers([mapper], contextWithoutFirstName, payload);

      expect(payload).toEqual({
        name: 'User',
      });
    });

    it('should not add name when both firstName and lastName are null', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-23',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'oidc-full-name-mapper',
        name: 'full-name-mapper',
        config: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const contextWithoutName: MapperContext = {
        ...context,
        firstName: null,
        lastName: null,
      };

      const payload = {};
      executor.executeMappers([mapper], contextWithoutName, payload);

      expect(payload).toEqual({});
    });
  });

  describe('oidc-organization-membership-mapper', () => {
    const orgMapper = (
      config: Record<string, unknown> = {},
    ): ProtocolMapper => ({
      id: 'mapper-org',
      clientScopeId: 'scope-org',
      protocol: 'openid-connect',
      mapperType: 'oidc-organization-membership-mapper',
      name: 'organization',
      config: {
        'claim.name': 'organization',
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'true',
        ...config,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const withOrgs: MapperContext = {
      ...context,
      organizations: [
        { id: 'id-a', alias: 'acme', name: 'Acme' },
        { id: 'id-b', alias: 'beta', name: 'Beta' },
      ],
    };

    it('writes the aliases of the organizations in the context', () => {
      for (const target of ['access', 'id', 'userinfo'] as const) {
        expect(
          executor.executeMappers([orgMapper()], withOrgs, {}, target),
        ).toEqual({ organization: ['acme', 'beta'] });
      }
    });

    it('writes an object keyed by alias with addOrganizationId', () => {
      expect(
        executor.executeMappers(
          [orgMapper({ addOrganizationId: 'true' })],
          withOrgs,
          {},
        ),
      ).toEqual({
        organization: { acme: { id: 'id-a' }, beta: { id: 'id-b' } },
      });
    });

    it('honours another claim name', () => {
      expect(
        executor.executeMappers(
          [orgMapper({ 'claim.name': 'orgs' })],
          withOrgs,
          {},
        ),
      ).toEqual({ orgs: ['acme', 'beta'] });
    });

    it('writes nothing without organizations', () => {
      expect(executor.executeMappers([orgMapper()], context, {})).toEqual({});
      expect(
        executor.executeMappers(
          [orgMapper()],
          { ...context, organizations: [] },
          {},
        ),
      ).toEqual({});
    });

    it('follows the per-output switches', () => {
      expect(
        executor.executeMappers(
          [
            orgMapper({
              'id.token.claim': 'false',
              'userinfo.token.claim': 'false',
            }),
          ],
          withOrgs,
          {},
          'id',
        ),
      ).toEqual({});
    });

    it('is recognised by hasOrganizationMapper', () => {
      expect(hasOrganizationMapper([orgMapper()])).toBe(true);
      expect(
        hasOrganizationMapper([
          { mapperType: 'oidc-full-name-mapper' } as ProtocolMapper,
        ]),
      ).toBe(false);
    });
  });

  describe('oidc-group-membership-mapper', () => {
    const groupMapper = (
      config: Record<string, unknown> = {},
    ): ProtocolMapper => ({
      id: 'mapper-groups',
      clientScopeId: 'scope-groups',
      protocol: 'openid-connect',
      mapperType: 'oidc-group-membership-mapper',
      name: 'groups',
      config: {
        'claim.name': 'groups',
        'full.path': 'true',
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'true',
        ...config,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const withGroups: MapperContext = {
      ...context,
      groups: [
        { name: 'sales', path: '/sales' },
        { name: 'backend', path: '/engineering/backend' },
      ],
    };

    it('writes the full paths of the groups in the context, sorted', () => {
      expect(
        executor.executeMappers([groupMapper()], withGroups, {}, 'access'),
      ).toEqual({ groups: ['/engineering/backend', '/sales'] });
    });

    it('writes the group names without full.path, or with it off', () => {
      for (const fullPath of [undefined, 'false', false]) {
        const mapper = groupMapper();
        const config = mapper.config as Record<string, unknown>;
        if (fullPath === undefined) delete config['full.path'];
        else config['full.path'] = fullPath;
        expect(executor.executeMappers([mapper], withGroups, {})).toEqual({
          groups: ['backend', 'sales'],
        });
      }
      expect(
        executor.executeMappers(
          [groupMapper({ 'full.path': true })],
          withGroups,
          {},
        ),
      ).toEqual({ groups: ['/engineering/backend', '/sales'] });
    });

    it('honours another claim name, and defaults to groups', () => {
      expect(
        executor.executeMappers(
          [groupMapper({ 'claim.name': 'memberOf' })],
          withGroups,
          {},
        ),
      ).toEqual({ memberOf: ['/engineering/backend', '/sales'] });
      for (const name of [undefined, '', '  ']) {
        expect(
          executor.executeMappers(
            [groupMapper({ 'claim.name': name })],
            withGroups,
            {},
          ),
        ).toEqual({ groups: ['/engineering/backend', '/sales'] });
      }
    });

    it('writes nothing without groups', () => {
      expect(executor.executeMappers([groupMapper()], context, {})).toEqual({});
      expect(
        executor.executeMappers(
          [groupMapper()],
          { ...context, groups: [] },
          {},
        ),
      ).toEqual({});
    });

    it('goes to each output its switch turns on, and to no other', () => {
      const targets = ['access', 'id', 'userinfo', 'introspection'] as const;
      const keys = {
        access: 'access.token.claim',
        id: 'id.token.claim',
        userinfo: 'userinfo.token.claim',
        introspection: 'introspection.token.claim',
      };
      for (const only of targets) {
        const config = Object.fromEntries(
          targets.map((t) => [keys[t], t === only ? 'true' : 'false']),
        );
        for (const target of targets) {
          expect(
            executor.executeMappers(
              [groupMapper(config)],
              withGroups,
              {},
              target,
            ),
          ).toEqual(
            target === only
              ? { groups: ['/engineering/backend', '/sales'] }
              : {},
          );
        }
      }
    });

    it('goes to introspection without the switch, as in Keycloak', () => {
      expect(
        executor.executeMappers(
          [groupMapper({ 'access.token.claim': 'false' })],
          withGroups,
          {},
          'introspection',
        ),
      ).toEqual({ groups: ['/engineering/backend', '/sales'] });
    });

    it('is recognised by hasGroupMembershipMapper', () => {
      expect(hasGroupMembershipMapper([groupMapper()])).toBe(true);
      expect(
        hasGroupMembershipMapper([
          {
            mapperType: 'oidc-organization-membership-mapper',
          } as ProtocolMapper,
        ]),
      ).toBe(false);
    });
  });

  describe('executeMappers with multiple mappers', () => {
    it('should execute multiple mappers in sequence', () => {
      const mappers: ProtocolMapper[] = [
        {
          id: 'mapper-24',
          clientScopeId: 'scope-1',
          protocol: 'openid-connect',
          mapperType: 'oidc-usermodel-attribute-mapper',
          name: 'username-mapper',
          config: {
            'user.attribute': 'username',
            'claim.name': 'preferred_username',
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'mapper-25',
          clientScopeId: 'scope-1',
          protocol: 'openid-connect',
          mapperType: 'oidc-hardcoded-claim-mapper',
          name: 'hardcoded-mapper',
          config: {
            'claim.name': 'custom_claim',
            'claim.value': 'custom-value',
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'mapper-26',
          clientScopeId: 'scope-1',
          protocol: 'openid-connect',
          mapperType: 'oidc-full-name-mapper',
          name: 'full-name-mapper',
          config: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const payload = {};
      executor.executeMappers(mappers, context, payload);

      expect(payload).toEqual({
        preferred_username: 'testuser',
        custom_claim: 'custom-value',
        name: 'Test User',
      });
    });

    it('should return the modified payload', () => {
      const mappers: ProtocolMapper[] = [
        {
          id: 'mapper-27',
          clientScopeId: 'scope-1',
          protocol: 'openid-connect',
          mapperType: 'oidc-usermodel-attribute-mapper',
          name: 'email-mapper',
          config: {
            'user.attribute': 'email',
            'claim.name': 'email',
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const payload = { existing: 'value' };
      const result = executor.executeMappers(mappers, context, payload);

      expect(result).toBe(payload);
      expect(result).toEqual({
        existing: 'value',
        email: 'test@example.com',
      });
    });
  });

  describe('unknown mapper types', () => {
    it('should ignore unknown mapper types', () => {
      const mapper: ProtocolMapper = {
        id: 'mapper-28',
        clientScopeId: 'scope-1',
        protocol: 'openid-connect',
        mapperType: 'unknown-mapper-type',
        name: 'unknown-mapper',
        config: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const payload = { existing: 'value' };
      executor.executeMappers([mapper], context, payload);

      expect(payload).toEqual({
        existing: 'value',
      });
    });
  });

  const hardcoded = (
    name: string,
    value: string,
    targets: Record<string, unknown> = {},
  ): ProtocolMapper => ({
    id: `mapper-${name}`,
    clientScopeId: 'scope-1',
    protocol: 'openid-connect',
    mapperType: 'oidc-hardcoded-claim-mapper',
    name,
    config: { 'claim.name': name, 'claim.value': value, ...targets },
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  describe('targets (access.token.claim, id.token.claim, userinfo.token.claim)', () => {
    it.each<[string, Record<string, unknown>, boolean, boolean, boolean]>([
      // A mapper stored before the switches existed: the access token only.
      ['no switch', {}, true, false, false],
      [
        'all three on',
        {
          'access.token.claim': 'true',
          'id.token.claim': 'true',
          'userinfo.token.claim': 'true',
        },
        true,
        true,
        true,
      ],
      [
        'booleans',
        {
          'access.token.claim': false,
          'id.token.claim': true,
          'userinfo.token.claim': false,
        },
        false,
        true,
        false,
      ],
      // As in Keycloak: a missing userinfo switch follows the ID token's.
      [
        'ID token only, userinfo left out',
        { 'id.token.claim': 'true' },
        true,
        true,
        true,
      ],
      [
        'userinfo only',
        {
          'access.token.claim': 'false',
          'id.token.claim': 'false',
          'userinfo.token.claim': 'true',
        },
        false,
        false,
        true,
      ],
      [
        'a value that is not a boolean',
        { 'id.token.claim': 'yes' },
        true,
        false,
        false,
      ],
    ])('%s', (_, targets, access, id, userinfo) => {
      const mapper = hardcoded('tenant', 'acme', targets);
      expect(mapperAppliesTo(mapper, 'access')).toBe(access);
      expect(mapperAppliesTo(mapper, 'id')).toBe(id);
      expect(mapperAppliesTo(mapper, 'userinfo')).toBe(userinfo);

      for (const [target, expected] of [
        ['access', access],
        ['id', id],
        ['userinfo', userinfo],
      ] as const) {
        const payload = executor.executeMappers([mapper], context, {}, target);
        expect(payload).toEqual(expected ? { tenant: 'acme' } : {});
      }
    });

    it('defaults to the access token when no target is given', () => {
      const payload = executor.executeMappers(
        [hardcoded('tenant', 'acme', { 'access.token.claim': 'false' })],
        context,
        {},
      );
      expect(payload).toEqual({});
    });
  });

  describe('a mapper that fails', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    // Writes realm_access, then throws reading the client roles.
    const failingContext = {
      ...context,
      get resourceAccess(): Record<string, { roles: string[] }> {
        throw new TypeError('secret-value-from-user');
      },
    } as MapperContext;
    const roles: ProtocolMapper = {
      id: 'mapper-roles',
      clientScopeId: 'scope-1',
      protocol: 'openid-connect',
      mapperType: 'oidc-role-list-mapper',
      name: 'realm roles',
      config: { 'claim.name': 'realm_access' },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it('is left out, with what it wrote, and the other mappers still run', () => {
      const payload = executor.executeMappers(
        [hardcoded('before', 'b'), roles, hardcoded('after', 'a')],
        failingContext,
        { existing: 'value' },
        'access',
        { realm: 'acme', clientId: 'web-app' },
      );

      expect(payload).toEqual({ existing: 'value', before: 'b', after: 'a' });
    });

    it('is logged as a warning naming the mapper, client and realm, but no values', () => {
      executor.executeMappers(
        [
          hardcoded('tenant', 'top-secret-claim', { 'id.token.claim': 'true' }),
          {
            ...roles,
            config: { ...(roles.config as object), 'id.token.claim': 'true' },
          },
        ],
        failingContext,
        {},
        'id',
        { realm: 'acme', clientId: 'web-app' },
      );

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain("'realm roles'");
      expect(line).toContain('oidc-role-list-mapper');
      expect(line).toContain("'web-app'");
      expect(line).toContain("'acme'");
      expect(line).toContain('id claims');
      expect(line).toContain('TypeError');
      expect(line).not.toContain('secret-value-from-user');
      expect(line).not.toContain('top-secret-claim');
      expect(line).not.toContain('testuser');
      expect(line).not.toContain('admin');
    });
  });

  describe('withoutReservedClaims', () => {
    it('drops every claim only the server sets', () => {
      const reserved = Object.fromEntries(
        [...RESERVED_CLAIMS].map((name) => [name, 'x']),
      );
      expect(
        withoutReservedClaims({ ...reserved, tenant: 'acme', email: 'e' }),
      ).toEqual({ tenant: 'acme', email: 'e' });
    });

    it.each([
      'iss',
      'sub',
      'aud',
      'exp',
      'iat',
      'nonce',
      'auth_time',
      'acr',
      'at_hash',
      'cnf',
    ])('reserves %s', (name) => {
      expect(RESERVED_CLAIMS.has(name)).toBe(true);
    });
  });
});

describe('accessTokenAudiences', () => {
  const mapper = (
    config: Record<string, unknown>,
    mapperType = 'oidc-audience-mapper',
  ) => ({ mapperType, config });

  it("reads Keycloak's client and custom audiences, in order and once each", () => {
    expect(
      accessTokenAudiences([
        mapper({ 'included.client.audience': 'orders-api' }),
        mapper({ 'included.custom.audience': 'https://api.example.com' }),
        mapper({ 'included.client.audience': 'orders-api' }),
      ]),
    ).toEqual(['orders-api', 'https://api.example.com']);
  });

  it('leaves out audience mappers that do not go to the access token', () => {
    expect(
      accessTokenAudiences([
        mapper({
          'included.client.audience': 'orders-api',
          'access.token.claim': 'false',
        }),
      ]),
    ).toEqual([]);
  });

  it('ignores every other mapper type, even one naming aud', () => {
    expect(
      accessTokenAudiences([
        mapper(
          { 'claim.name': 'aud', 'claim.value': 'evil' },
          'oidc-hardcoded-claim-mapper',
        ),
        mapper({ 'included.client.audience': '   ' }),
        mapper({ 'included.client.audience': 42 }),
      ]),
    ).toEqual([]);
  });
});
