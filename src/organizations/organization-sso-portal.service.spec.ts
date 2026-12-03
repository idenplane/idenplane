import type { Organization, Realm } from '@prisma/client';
import { CryptoService } from '../crypto/crypto.service.js';
import { serverText } from '../theme/server-messages.js';
import {
  OrganizationSsoPortalService,
  managedIdpAlias,
} from './organization-sso-portal.service.js';
import { SsoSetupError, type SsoHttp } from './organization-sso-setup.js';
import type { OrgAdminContext } from './organization-admin-portal.service.js';

const ISSUER = 'https://login.acme.example';
const DISCOVERY = JSON.stringify({
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/keys`,
});

const realm = { id: 'realm-1', name: 'acme-realm' } as Realm;
const org = {
  id: 'org-a',
  realmId: 'realm-1',
  slug: 'org-a',
  name: 'Org A',
  displayName: 'Acme',
  verifiedDomains: [],
  ssoRedirectByEmailDomain: false,
} as unknown as Organization;
const ctx: OrgAdminContext = {
  realm,
  organization: org,
  role: 'admin',
  actor: { id: 'actor-1', username: 'alice' },
};

describe('OrganizationSsoPortalService', () => {
  let prisma: any;
  let tx: any;
  let events: { recordAdminEvent: jest.Mock };
  let http: SsoHttp & { get: jest.Mock; assertPublic: jest.Mock };
  let service: OrganizationSsoPortalService;

  beforeEach(() => {
    tx = {
      identityProvider: {
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      organizationSsoConnection: {
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };
    prisma = {
      organizationSsoConnection: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      },
      identityProvider: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
      organization: { update: jest.fn() },
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function' ? (arg as (t: unknown) => unknown)(tx) : arg,
      ),
    };
    events = { recordAdminEvent: jest.fn().mockResolvedValue(undefined) };
    http = {
      get: jest.fn().mockResolvedValue(DISCOVERY),
      assertPublic: jest.fn().mockResolvedValue(undefined),
    };
    service = new OrganizationSsoPortalService(
      prisma,
      new CryptoService(),
      events as any,
    );
    service.http = http;
  });

  it('names the organization’s provider after its slug', () => {
    expect(managedIdpAlias('org-a')).toBe('org-org-a');
  });

  it('creates the organization’s own OIDC provider, not trusted for email realm-wide', async () => {
    const result = await service.saveOidc(ctx, {
      discoveryUrl: ISSUER,
      clientId: 'acme-client',
      clientSecret: 's3cret',
    });
    expect(result).toEqual({ ok: true, message: serverText('msgOrgSsoSaved') });
    const created = tx.identityProvider.create.mock.calls[0][0].data;
    expect(created).toEqual(
      expect.objectContaining({
        realmId: 'realm-1',
        alias: 'org-org-a',
        providerType: 'oidc',
        clientId: 'acme-client',
        issuer: ISSUER,
        tokenUrl: `${ISSUER}/token`,
        jwksUrl: `${ISSUER}/keys`,
        trustEmail: false,
        syncUserProfile: false,
        linkOnly: false,
      }),
    );
    // The secret is stored encrypted.
    expect(created.clientSecret).not.toBe('s3cret');
    expect(tx.organizationSsoConnection.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-a',
        type: 'oidc',
        identityProviderAlias: 'org-org-a',
        managedIdentityProvider: true,
        config: {
          discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
          issuer: ISSUER,
        },
      }),
    });
    expect(events.recordAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        adminUserId: 'actor-1',
        operationType: 'CREATE',
        resourcePath: 'organizations/org-a/sso-connection',
        always: true,
      }),
    );
  });

  it('never takes over a realm provider that is not the organization’s', async () => {
    prisma.identityProvider.findUnique.mockResolvedValue({ id: 'idp-x' });
    const result = await service.saveOidc(ctx, {
      discoveryUrl: ISSUER,
      clientId: 'acme-client',
      clientSecret: 's3cret',
    });
    expect(result).toEqual({
      ok: false,
      error: serverText('msgOrgSsoAliasTaken'),
    });
    expect(tx.identityProvider.update).not.toHaveBeenCalled();
    expect(tx.identityProvider.create).not.toHaveBeenCalled();
  });

  it('asks for a client secret for a new connection', async () => {
    expect(
      await service.saveOidc(ctx, { discoveryUrl: ISSUER, clientId: 'c' }),
    ).toEqual({ ok: false, error: serverText('msgOrgSsoClientRequired') });
    expect(http.get).not.toHaveBeenCalled();
  });

  it('shows why the discovery failed', async () => {
    http.get.mockRejectedValue(new SsoSetupError('msgOrgSsoUrlNotPublic'));
    expect(
      await service.saveOidc(ctx, {
        discoveryUrl: 'https://intranet.example',
        clientId: 'c',
        clientSecret: 's',
      }),
    ).toEqual({ ok: false, error: serverText('msgOrgSsoUrlNotPublic') });
  });

  describe('with a saved OIDC connection', () => {
    const connection = {
      id: 'conn-1',
      organizationId: 'org-a',
      type: 'oidc',
      enabled: true,
      managedIdentityProvider: true,
      identityProviderAlias: 'org-org-a',
      config: { discoveryUrl: `${ISSUER}/.well-known/openid-configuration` },
    };
    const idp = {
      id: 'idp-1',
      alias: 'org-org-a',
      enabled: true,
      providerType: 'oidc',
      clientId: 'acme-client',
      clientSecret: 'sealed',
      issuer: ISSUER,
      authorizationUrl: `${ISSUER}/authorize`,
      tokenUrl: `${ISSUER}/token`,
      jwksUrl: `${ISSUER}/keys`,
    };

    beforeEach(() => {
      prisma.organizationSsoConnection.findFirst.mockResolvedValue(connection);
      prisma.identityProvider.findUnique.mockResolvedValue(idp);
    });

    it('updates its own provider and keeps the saved secret when none is sent', async () => {
      expect(
        (
          await service.saveOidc(ctx, {
            discoveryUrl: ISSUER,
            clientId: 'acme-client-2',
          })
        ).ok,
      ).toBe(true);
      expect(tx.identityProvider.update).toHaveBeenCalledWith({
        where: { id: 'idp-1' },
        data: expect.objectContaining({
          clientId: 'acme-client-2',
          clientSecret: 'sealed',
        }),
      });
    });

    it('tests the connection: discovery unchanged and keys published', async () => {
      http.get
        .mockResolvedValueOnce(DISCOVERY)
        .mockResolvedValueOnce('{"keys":[{"kty":"RSA"}]}');
      expect(await service.test(ctx)).toEqual({
        ok: true,
        message: serverText('msgOrgSsoTestPassed'),
      });
    });

    it('reports a provider whose configuration changed', async () => {
      http.get.mockResolvedValueOnce(
        JSON.stringify({
          ...JSON.parse(DISCOVERY),
          token_endpoint: `${ISSUER}/v2/token`,
        }),
      );
      expect(await service.test(ctx)).toEqual({
        ok: false,
        error: serverText('msgOrgSsoTestChanged'),
      });
    });

    it('reports a provider without signing keys', async () => {
      http.get
        .mockResolvedValueOnce(DISCOVERY)
        .mockResolvedValueOnce('{"keys":[]}');
      expect(await service.test(ctx)).toEqual({
        ok: false,
        error: serverText('msgOrgSsoTestKeysFailed'),
      });
    });

    it('turns the connection and its provider off together', async () => {
      await service.setEnabled(ctx, false);
      expect(prisma.organizationSsoConnection.update).toHaveBeenCalledWith({
        where: { id: 'conn-1' },
        data: { enabled: false },
      });
      expect(prisma.identityProvider.update).toHaveBeenCalledWith({
        where: { id: 'idp-1' },
        data: { enabled: false },
      });
    });

    it('deletes the connection with its provider', async () => {
      expect((await service.remove(ctx)).ok).toBe(true);
      expect(tx.organizationSsoConnection.delete).toHaveBeenCalledWith({
        where: { id: 'conn-1' },
      });
      expect(tx.identityProvider.delete).toHaveBeenCalledWith({
        where: { id: 'idp-1' },
      });
    });
  });

  it('cannot test, switch or delete what is not set up', async () => {
    const notSetUp = { ok: false, error: serverText('msgOrgSsoNotConfigured') };
    expect(await service.test(ctx)).toEqual(notSetUp);
    expect(await service.setEnabled(ctx, true)).toEqual(notSetUp);
    expect(await service.remove(ctx)).toEqual(notSetUp);
  });

  it('shows what to register at the identity provider', async () => {
    const view = await service.view(ctx);
    expect(view.connection).toBeNull();
    expect(view.serviceProvider.redirectUri).toMatch(
      /\/realms\/acme-realm\/broker\/org-org-a\/callback$/,
    );
    expect(view.serviceProvider.acsUrl).toMatch(
      /\/realms\/acme-realm\/broker\/org-org-a\/saml\/acs$/,
    );
    expect(view.serviceProvider.sloUrl).toMatch(
      /\/realms\/acme-realm\/broker\/org-org-a\/saml\/slo$/,
    );
  });

  it('turns home-realm discovery on for the organization', async () => {
    expect(await service.setRedirect(ctx, true)).toEqual({
      ok: true,
      message: serverText('msgOrgSsoRedirectOn'),
    });
    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'org-a' },
      data: { ssoRedirectByEmailDomain: true },
    });
  });
});
