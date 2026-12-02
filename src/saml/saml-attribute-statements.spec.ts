import { BadRequestException } from '@nestjs/common';
import { generateKeyPairSync } from 'crypto';
import type { Realm, SamlServiceProvider, User } from '@prisma/client';
import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
import { SamlIdpService } from './saml-idp.service.js';
import {
  checkAttributeStatements,
  readAttributeStatements,
} from './saml-attribute-statements.js';

describe('SAML attribute statements', () => {
  describe('checkAttributeStatements', () => {
    it('{} and null are the five defaults only', () => {
      for (const value of [{}, null, undefined]) {
        expect(checkAttributeStatements(value)).toEqual({
          ok: true,
          config: {
            includeDefaults: true,
            roles: null,
            groups: null,
            attributes: [],
          },
        });
      }
    });

    it('normalizes a full setting', () => {
      expect(
        checkAttributeStatements({
          includeDefaults: false,
          roles: { name: ' Role ', clientId: 'my-app' },
          groups: { name: 'groups', fullPath: true, nameFormat: 'uri' },
          attributes: [
            { name: 'dept', source: 'user-attribute', value: ' department ' },
            { name: 'tenant', source: 'static', value: 'acme' },
          ],
        }),
      ).toEqual({
        ok: true,
        config: {
          includeDefaults: false,
          roles: { name: 'Role', nameFormat: 'basic', clientId: 'my-app' },
          groups: { name: 'groups', nameFormat: 'uri', fullPath: true },
          attributes: [
            {
              name: 'dept',
              nameFormat: 'basic',
              source: 'user-attribute',
              value: 'department',
            },
            {
              name: 'tenant',
              nameFormat: 'basic',
              source: 'static',
              value: 'acme',
            },
          ],
        },
      });
    });

    it.each([
      ['a string', 'x', 'attributeStatements must be an object'],
      [
        'an unknown key',
        { role: {} },
        'attributeStatements.role is not a known',
      ],
      ['roles without a name', { roles: {} }, 'roles.name is required'],
      [
        'a bad name format',
        { groups: { name: 'g', nameFormat: 'urn' } },
        'groups.nameFormat must be one of basic, uri, unspecified',
      ],
      [
        'a bad fullPath',
        { groups: { name: 'g', fullPath: 'yes' } },
        'groups.fullPath must be a boolean',
      ],
      [
        'an unknown source',
        { attributes: [{ name: 'a', source: 'script', value: 'x' }] },
        'attributes[0].source must be one of static, user-attribute',
      ],
      [
        'a static attribute without a value',
        { attributes: [{ name: 'a', source: 'static', value: '' }] },
        'attributes[0].value is required',
      ],
      [
        'a name used twice',
        { roles: { name: 'email' } },
        "attribute name 'email' is used more than once",
      ],
      [
        'too many attributes',
        {
          attributes: Array.from({ length: 51 }, (_, i) => ({
            name: `a${i}`,
            source: 'static',
            value: 'v',
          })),
        },
        'at most 50 entries',
      ],
    ])('refuses %s', (_label, value, message) => {
      const r = checkAttributeStatements(value);
      expect(r.ok).toBe(false);
      expect(r.ok ? '' : r.errors.join('\n')).toContain(message);
    });

    it('lets a provider reuse a default name once the defaults are off', () => {
      expect(
        checkAttributeStatements({
          includeDefaults: false,
          attributes: [
            { name: 'email', source: 'user-attribute', value: 'email' },
          ],
        }).ok,
      ).toBe(true);
    });

    it('reads a stored value that no longer passes as the defaults only', () => {
      expect(readAttributeStatements({ roles: 'Role' })).toEqual({
        includeDefaults: true,
        roles: null,
        groups: null,
        attributes: [],
      });
    });
  });

  describe('in the assertion', () => {
    let publicKeyPem: string;
    let privateKeyPem: string;
    beforeAll(() => {
      const pair = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      publicKeyPem = pair.publicKey;
      privateKeyPem = pair.privateKey;
    });

    const realm = { id: 'realm-1', name: 'acme' } as Realm;
    const user = {
      id: 'user-1',
      realmId: 'realm-1',
      username: 'amira',
      email: 'amira@example.com',
      firstName: 'Amira',
      lastName: null,
    } as User;
    const baseSp = {
      id: 'sp-1',
      realmId: 'realm-1',
      entityId: 'https://sp.example.com',
      name: 'SP',
      enabled: true,
      acsUrl: 'https://sp.example.com/acs',
      sloUrl: null,
      certificate: null,
      nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      signAssertions: false,
      signResponses: false,
      attributeStatements: {},
      validRedirectUris: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    } as SamlServiceProvider;

    const groups: Record<
      string,
      {
        id: string;
        name: string;
        parentId: string | null;
        groupRoles: unknown[];
      }
    > = {
      'g-eng': {
        id: 'g-eng',
        name: 'engineering',
        parentId: null,
        groupRoles: [
          {
            role: {
              id: 'r-g',
              name: 'from-group',
              clientId: null,
              client: null,
            },
          },
        ],
      },
      'g-be': {
        id: 'g-be',
        name: 'backend',
        parentId: 'g-eng',
        groupRoles: [],
      },
    };

    function service() {
      const prisma = {
        client: { findUnique: jest.fn() },
        realmSigningKey: {
          findFirst: jest.fn().mockResolvedValue({
            kid: 'k1',
            publicKey: publicKeyPem,
            privateKey: privateKeyPem,
          }),
        },
        userRole: {
          findMany: jest.fn().mockResolvedValue([
            {
              role: {
                id: 'r-1',
                name: 'developer',
                clientId: null,
                client: null,
              },
            },
            {
              role: {
                id: 'r-2',
                name: 'editor',
                clientId: 'c-1',
                client: { clientId: 'my-app' },
              },
            },
            {
              role: {
                id: 'r-3',
                name: 'other',
                clientId: 'c-2',
                client: { clientId: 'other-app' },
              },
            },
          ]),
        },
        userGroup: {
          findMany: jest.fn(async ({ select }: any) =>
            select.group
              ? [{ group: groups['g-be'] }, { group: groups['g-eng'] }]
              : [{ groupId: 'g-be' }, { groupId: 'g-eng' }],
          ),
        },
        group: {
          findUnique: jest.fn(
            async ({ where }: any) => groups[where.id] ?? null,
          ),
          findMany: jest.fn(async ({ where }: any) =>
            (where.id.in as string[]).map((id) => groups[id]).filter(Boolean),
          ),
        },
        // developer is a composite role that contains reader.
        roleComposite: {
          findMany: jest.fn(async ({ where }: any) =>
            (where.parentRoleId.in as string[]).includes('r-1')
              ? [
                  {
                    childRole: {
                      id: 'r-c',
                      name: 'reader',
                      clientId: null,
                      client: null,
                    },
                  },
                ]
              : [],
          ),
        },
        userAttribute: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { value: 'R&D <core>', attribute: { name: 'department' } },
            ]),
        },
        customAttribute: {
          findMany: jest.fn(async ({ where }: any) =>
            (where.name.in as string[])
              .filter((n) => n === 'department')
              .map((name) => ({ name })),
          ),
        },
        samlServiceProvider: {
          create: jest.fn(async ({ data }: any) => data),
          findFirst: jest.fn().mockResolvedValue(baseSp),
          update: jest.fn(async ({ data }: any) => data),
        },
      };
      const attributes = {
        getOidcClaimsForUser: jest.fn().mockResolvedValue({}),
      };
      const svc = new SamlIdpService(
        lookupsBackedBy(prisma as any) as any,
        prisma as any,
        {} as any,
        { isLeader: () => true } as any,
        attributes as any,
      );
      return { svc, prisma };
    }

    async function assertionOf(attributeStatements: unknown) {
      const { svc } = service();
      const b64 = await svc.createSamlResponse(
        realm,
        {
          ...baseSp,
          attributeStatements: attributeStatements as object,
        },
        user,
      );
      const xml = Buffer.from(b64, 'base64').toString('utf-8');
      const statement =
        /<saml:AttributeStatement>[\s\S]*<\/saml:AttributeStatement>/.exec(xml);
      const attrs: Record<string, { format: string; values: string[] }> = {};
      for (const m of (statement?.[0] ?? '').matchAll(
        /<saml:Attribute Name="([^"]*)" NameFormat="([^"]*)">([\s\S]*?)<\/saml:Attribute>/g,
      )) {
        attrs[m[1]] = {
          format: m[2],
          values: [...m[3].matchAll(/>([^<]*)<\/saml:AttributeValue>/g)].map(
            (v) => v[1],
          ),
        };
      }
      return { xml, attrs };
    }

    it('{}: the five attributes as before, nothing else', async () => {
      const { xml, attrs } = await assertionOf({});
      expect(Object.keys(attrs)).toEqual([
        'email',
        'firstName',
        'username',
        'uid',
      ]);
      expect(attrs['email']).toEqual({
        format: 'urn:oasis:names:tc:SAML:2.0:attrname-format:basic',
        values: ['amira@example.com'],
      });
      expect(xml).toContain(
        `    <saml:Attribute Name="username" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">
      <saml:AttributeValue xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">amira</saml:AttributeValue>
    </saml:Attribute>`,
      );
    });

    it('roles: realm roles, direct, through groups and composites, one value each', async () => {
      const { attrs } = await assertionOf({ roles: { name: 'Role' } });
      expect(attrs['Role'].values.sort()).toEqual([
        'developer',
        'from-group',
        'reader',
      ]);
      expect(attrs['email']).toBeDefined();
    });

    it("roles with a client: that client's roles too, never another's", async () => {
      const { attrs } = await assertionOf({
        roles: { name: 'Role', clientId: 'my-app', nameFormat: 'uri' },
      });
      expect(attrs['Role']).toEqual({
        format: 'urn:oasis:names:tc:SAML:2.0:attrname-format:uri',
        values: expect.arrayContaining(['developer', 'from-group', 'editor']),
      });
      expect(attrs['Role'].values).not.toContain('other');
    });

    it('groups: names, or paths with fullPath', async () => {
      expect(
        (await assertionOf({ groups: { name: 'groups' } })).attrs['groups']
          .values,
      ).toEqual(['backend', 'engineering']);
      expect(
        (await assertionOf({ groups: { name: 'groups', fullPath: true } }))
          .attrs['groups'].values,
      ).toEqual(['/engineering', '/engineering/backend']);
    });

    it('static, user-field and custom attributes (escaped); missing values left out', async () => {
      const { attrs } = await assertionOf({
        includeDefaults: false,
        attributes: [
          { name: 'tenant', source: 'static', value: 'acme & co' },
          { name: 'mail', source: 'user-attribute', value: 'email' },
          { name: 'sn', source: 'user-attribute', value: 'lastName' },
          { name: 'dept', source: 'user-attribute', value: 'department' },
          { name: 'cost', source: 'user-attribute', value: 'cost-center' },
        ],
      });
      expect(attrs).toEqual({
        tenant: expect.objectContaining({ values: ['acme &amp; co'] }),
        mail: expect.objectContaining({ values: ['amira@example.com'] }),
        dept: expect.objectContaining({ values: ['R&amp;D &lt;core&gt;'] }),
      });
    });

    it('createSp and updateSp check the setting and its custom attributes', async () => {
      const { svc, prisma } = service();
      const sp = {
        entityId: 'https://sp2.example.com',
        name: 'SP 2',
        acsUrl: 'https://sp2.example.com/acs',
      };
      await svc.createSp(realm, {
        ...sp,
        attributeStatements: {
          roles: { name: 'Role' },
          attributes: [
            { name: 'dept', source: 'user-attribute', value: 'department' },
          ],
        },
      });
      expect(prisma.samlServiceProvider.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          attributeStatements: expect.objectContaining({
            roles: { name: 'Role', nameFormat: 'basic', clientId: null },
          }),
        }),
      });

      // Without the setting, the column keeps its default ({}).
      prisma.samlServiceProvider.create.mockClear();
      await svc.createSp(realm, sp);
      expect(
        prisma.samlServiceProvider.create.mock.calls[0][0].data,
      ).not.toHaveProperty('attributeStatements');

      await expect(
        svc.createSp(realm, {
          ...sp,
          attributeStatements: {
            attributes: [
              { name: 'cc', source: 'user-attribute', value: 'cost-center' },
            ],
          },
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        svc.updateSp(realm, 'sp-1', {
          attributeStatements: { roles: { name: '' } },
        }),
      ).rejects.toThrow(BadRequestException);

      await svc.updateSp(realm, 'sp-1', {
        attributeStatements: { groups: { name: 'groups' } },
      });
      expect(prisma.samlServiceProvider.update).toHaveBeenCalledWith({
        where: { id: 'sp-1' },
        data: {
          attributeStatements: expect.objectContaining({
            groups: { name: 'groups', nameFormat: 'basic', fullPath: false },
          }),
        },
      });
    });
  });
});
