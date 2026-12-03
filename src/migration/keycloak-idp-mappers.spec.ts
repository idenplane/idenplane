import { KeycloakImporterService } from './keycloak-importer.service.js';
import { keycloakIdpMappers, parseRole } from './keycloak-idp-mappers.js';
import type { KeycloakRealmExport } from './keycloak-types.js';

describe('Keycloak identity provider mappers', () => {
  const clientIds = new Set(['my-app', 'my.dotted.app']);
  const convert = (
    mappers: {
      identityProviderMapper: string;
      config?: Record<string, string>;
      name?: string;
    }[],
    options: { providerSyncMode?: string; saml?: boolean } = {},
  ) =>
    keycloakIdpMappers(
      mappers.map((m) => ({ identityProviderAlias: 'kc', name: 'm', ...m })),
      { saml: false, clientIds, ...options },
    );

  it('Claim to Role, with the client role syntax and the sync modes', () => {
    const { mappers, notes } = convert([
      {
        name: 'a',
        identityProviderMapper: 'oidc-role-idp-mapper',
        config: {
          claim: 'groups',
          'claim.value': 'eng',
          role: 'developer',
          syncMode: 'FORCE',
        },
      },
      {
        name: 'b',
        identityProviderMapper: 'oidc-role-idp-mapper',
        config: {
          claim: 'groups',
          'claim.value': 'eng',
          role: 'my-app.editor',
          syncMode: 'LEGACY',
        },
      },
      {
        name: 'c',
        identityProviderMapper: 'oidc-role-idp-mapper',
        config: {
          claim: 'groups',
          role: 'my.dotted.app.viewer',
          syncMode: 'INHERIT',
        },
      },
    ]);
    expect(notes).toEqual([]);
    expect(mappers).toEqual([
      {
        name: 'a',
        mapperType: 'role',
        syncMode: 'FORCE',
        claim: 'groups',
        claimValue: 'eng',
        target: 'developer',
        targetClientId: null,
      },
      {
        name: 'b',
        mapperType: 'role',
        syncMode: 'IMPORT',
        claim: 'groups',
        claimValue: 'eng',
        target: 'editor',
        targetClientId: 'my-app',
      },
      {
        name: 'c',
        mapperType: 'role',
        syncMode: 'IMPORT',
        claim: 'groups',
        claimValue: null,
        target: 'viewer',
        targetClientId: 'my.dotted.app',
      },
    ]);
  });

  it("INHERIT and no sync mode follow the provider's", () => {
    const m = {
      identityProviderMapper: 'oidc-hardcoded-role-idp-mapper',
      config: { role: 'r' },
    };
    expect(
      convert([m], { providerSyncMode: 'FORCE' }).mappers[0].syncMode,
    ).toBe('FORCE');
    expect(convert([m]).mappers[0].syncMode).toBe('IMPORT');
  });

  it('SAML attribute to role, hardcoded role and group, advanced and role-to-role mappers', () => {
    const { mappers, notes } = convert([
      {
        identityProviderMapper: 'saml-role-idp-mapper',
        config: {
          'attribute.name': 'memberOf',
          'attribute.value': 'cn=eng',
          role: 'developer',
        },
      },
      {
        identityProviderMapper: 'oidc-hardcoded-role-idp-mapper',
        config: { role: 'user' },
      },
      {
        identityProviderMapper: 'oidc-hardcoded-group-idp-mapper',
        config: { group: '/staff/engineering' },
      },
      {
        identityProviderMapper: 'oidc-advanced-group-idp-mapper',
        config: { claims: '[{"key":"dept","value":"ops"}]', group: '/ops' },
      },
      {
        identityProviderMapper: 'saml-advanced-role-idp-mapper',
        config: { attributes: '[{"key":"tier","value":""}]', role: 'gold' },
      },
      {
        identityProviderMapper: 'keycloak-oidc-role-to-role-idp-mapper',
        config: { 'external.role': 'manager', role: 'manager' },
      },
    ]);
    expect(notes).toEqual([]);
    expect(
      mappers.map((m) => [m.mapperType, m.claim, m.claimValue, m.target]),
    ).toEqual([
      ['role', 'memberOf', 'cn=eng', 'developer'],
      ['role', null, null, 'user'],
      ['group', null, null, 'engineering'],
      ['group', 'dept', 'ops', 'ops'],
      ['role', 'tier', null, 'gold'],
      ['role', 'realm_access.roles', 'manager', 'manager'],
    ]);
  });

  it('attribute importers: custom attributes and names; email of a SAML provider stays in samlConfig', () => {
    const { mappers, notes } = convert(
      [
        {
          identityProviderMapper: 'saml-user-attribute-idp-mapper',
          config: { 'attribute.name': 'mail', 'user.attribute': 'email' },
        },
        {
          identityProviderMapper: 'saml-user-attribute-idp-mapper',
          config: { 'attribute.name': 'department', 'user.attribute': 'dept' },
        },
      ],
      { saml: true },
    );
    expect(notes).toEqual([]);
    expect(mappers).toEqual([
      expect.objectContaining({
        mapperType: 'attribute',
        claim: 'department',
        target: 'dept',
      }),
    ]);

    const oidc = convert([
      {
        identityProviderMapper: 'oidc-user-attribute-idp-mapper',
        config: { claim: 'given', 'user.attribute': 'firstName' },
      },
      {
        name: 'mail',
        identityProviderMapper: 'oidc-user-attribute-idp-mapper',
        config: { claim: 'mail', 'user.attribute': 'email' },
      },
    ]);
    expect(oidc.mappers).toEqual([
      expect.objectContaining({
        mapperType: 'attribute',
        claim: 'given',
        target: 'firstName',
      }),
    ]);
    expect(oidc.notes).toEqual([
      expect.stringContaining(
        "its mapper 'mail' was not imported: Idenplane mappers do not change the email",
      ),
    ]);
  });

  it('carries "regex claim values" over as claimValueRegex', () => {
    const { mappers, notes } = convert([
      {
        name: 'regex-role',
        identityProviderMapper: 'oidc-advanced-role-idp-mapper',
        config: {
          claims: '[{"key":"groups","value":"eng-.*"}]',
          'are.claim.values.regex': 'true',
          role: 'developer',
        },
      },
      {
        name: 'regex-group',
        identityProviderMapper: 'saml-advanced-group-idp-mapper',
        config: {
          attributes: '[{"key":"dept","value":"(sales|support)"}]',
          'are.attribute.values.regex': 'true',
          group: '/customers',
        },
      },
      {
        name: 'plain',
        identityProviderMapper: 'oidc-advanced-role-idp-mapper',
        config: {
          claims: '[{"key":"groups","value":"ops"}]',
          'are.claim.values.regex': 'false',
          role: 'operator',
        },
      },
    ]);
    expect(notes).toEqual([]);
    expect(mappers).toEqual([
      expect.objectContaining({
        name: 'regex-role',
        mapperType: 'role',
        claim: 'groups',
        claimValue: 'eng-.*',
        claimValueRegex: true,
        target: 'developer',
      }),
      expect.objectContaining({
        name: 'regex-group',
        mapperType: 'group',
        claim: 'dept',
        claimValue: '(sales|support)',
        claimValueRegex: true,
        target: 'customers',
      }),
      expect.objectContaining({ name: 'plain', claimValue: 'ops' }),
    ]);
    expect(mappers[2]).not.toHaveProperty('claimValueRegex');
  });

  it('names what it cannot carry over', () => {
    const { mappers, notes } = convert([
      {
        name: 'regex',
        identityProviderMapper: 'oidc-advanced-role-idp-mapper',
        config: {
          claims: '[{"key":"a","value":"(?<=x)b"}]',
          'are.claim.values.regex': 'true',
          role: 'r',
        },
      },
      {
        name: 'two',
        identityProviderMapper: 'oidc-advanced-role-idp-mapper',
        config: {
          claims: '[{"key":"a","value":"1"},{"key":"b","value":"2"}]',
          role: 'r',
        },
      },
      {
        name: 'friendly',
        identityProviderMapper: 'saml-role-idp-mapper',
        config: { 'attribute.friendly.name': 'Role', role: 'r' },
      },
      {
        name: 'client-ext',
        identityProviderMapper: 'keycloak-oidc-role-to-role-idp-mapper',
        config: { 'external.role': 'app.x', role: 'r' },
      },
      {
        name: 'tmpl',
        identityProviderMapper: 'oidc-username-idp-mapper',
        config: {},
      },
      {
        name: 'norole',
        identityProviderMapper: 'oidc-role-idp-mapper',
        config: { claim: 'c' },
      },
    ]);
    expect(mappers).toEqual([]);
    expect(notes).toEqual([
      expect.stringContaining(
        "'regex' was not imported: its regular expression is not accepted: invalid regular expression: lookarounds",
      ),
      expect.stringContaining(
        "'two' was not imported: it requires several claims",
      ),
      expect.stringContaining(
        "'friendly' was not imported: it reads the attribute by FriendlyName ('Role')",
      ),
      expect.stringContaining(
        "'client-ext' was not imported: it maps a client role",
      ),
      expect.stringContaining(
        "'tmpl' was not imported: Idenplane has no mapper of type 'oidc-username-idp-mapper'",
      ),
      expect.stringContaining("'norole' was not imported: it names no role"),
    ]);
  });

  it('parseRole tries every dot as the end of a clientId, else a realm role', () => {
    expect(parseRole('a.b', clientIds)).toEqual({
      role: 'a.b',
      clientId: null,
    });
    expect(parseRole('my-app.x.y', clientIds)).toEqual({
      role: 'x.y',
      clientId: 'my-app',
    });
    expect(parseRole('plain', clientIds)).toEqual({
      role: 'plain',
      clientId: null,
    });
  });

  describe('KeycloakImporterService', () => {
    const exportWithMappers = {
      realm: 'acme',
      clients: [{ clientId: 'my-app' }],
      identityProviders: [
        {
          alias: 'entra',
          providerId: 'oidc',
          enabled: true,
          config: {
            clientId: 'c',
            clientSecret: 's',
            authorizationUrl: 'https://login.example.com/auth',
            tokenUrl: 'https://login.example.com/token',
            syncMode: 'FORCE',
          },
        },
      ],
      identityProviderMappers: [
        {
          name: 'eng',
          identityProviderAlias: 'entra',
          identityProviderMapper: 'oidc-role-idp-mapper',
          config: {
            claim: 'groups',
            'claim.value': 'eng',
            role: 'developer',
            syncMode: 'INHERIT',
          },
        },
        {
          name: 'gone',
          identityProviderAlias: 'entra',
          identityProviderMapper: 'oidc-role-idp-mapper',
          config: { claim: 'groups', role: 'missing-role' },
        },
        {
          name: 'admin',
          identityProviderAlias: 'entra',
          identityProviderMapper: 'oidc-hardcoded-role-idp-mapper',
          config: { role: 'realm-management.realm-admin' },
        },
        {
          name: 'eng',
          identityProviderAlias: 'entra',
          identityProviderMapper: 'oidc-hardcoded-role-idp-mapper',
          config: { role: 'developer' },
        },
      ],
    } as unknown as KeycloakRealmExport;

    function importer() {
      const prisma: any = {
        realm: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'realm-1' }),
        },
        client: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'c-1' }),
        },
        role: {
          findFirst: jest.fn(async ({ where }: any) =>
            where.name === 'developer' && where.clientId === null
              ? { id: 'r-1', name: 'developer' }
              : null,
          ),
        },
        identityProvider: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'idp-1' }),
        },
        identityProviderMapper: { create: jest.fn() },
        $transaction: jest.fn((cb: (tx: any) => Promise<any>) => cb(prisma)),
      };
      const crypto = { encryptSecret: jest.fn((v: string) => `sealed:${v}`) };
      const service = new KeycloakImporterService(prisma, crypto as any);
      // Only the identity providers are under test here.
      for (const step of [
        'importRoles',
        'importGroups',
        'importClientScopes',
        'importClients',
        'importUsers',
      ]) {
        jest.spyOn(service as any, step).mockResolvedValue(undefined);
      }
      return { prisma, service };
    }

    it('creates the mappers whose role exists and reports the others', async () => {
      const { prisma, service } = importer();
      const report = await service.importRealm(exportWithMappers, {
        dryRun: false,
      });

      expect(prisma.identityProviderMapper.create).toHaveBeenCalledTimes(1);
      expect(prisma.identityProviderMapper.create).toHaveBeenCalledWith({
        data: {
          name: 'eng',
          mapperType: 'role',
          syncMode: 'FORCE',
          claim: 'groups',
          claimValue: 'eng',
          claimValueRegex: false,
          target: 'developer',
          targetClientId: null,
          identityProviderId: 'idp-1',
        },
      });
      const messages = report.warnings.map((w) => w.message);
      expect(messages).toEqual(
        expect.arrayContaining([
          "Identity provider 'entra': its mapper 'gone' was not imported: realm role 'missing-role' not found",
          // realm-management is not imported: neither are its admin roles.
          "Identity provider 'entra': its mapper 'admin' was not imported: realm role 'realm-management.realm-admin' not found",
          "Identity provider 'entra': its mapper 'eng' was not imported: another mapper has that name",
        ]),
      );
    });

    it('a dry run creates nothing', async () => {
      const { prisma, service } = importer();
      await service.importRealm(exportWithMappers, { dryRun: true });
      expect(prisma.identityProviderMapper.create).not.toHaveBeenCalled();
    });
  });
});
