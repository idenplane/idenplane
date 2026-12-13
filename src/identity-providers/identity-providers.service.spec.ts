jest.mock('../crypto/jwk.service.js', () => ({ JwkService: jest.fn() }));

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateIdentityProviderDto } from './dto/create-identity-provider.dto.js';
import { makeFakeIdp } from '../broker/saml/__mocks__/fake-saml-idp.js';
import { IdentityProvidersService } from './identity-providers.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';
import { CryptoService } from '../crypto/crypto.service.js';
import { SECRET_PLACEHOLDER } from '../realms/secret-placeholder.js';

describe('IdentityProvidersService', () => {
  let service: IdentityProvidersService;
  let prisma: MockPrismaService;
  const crypto = new CryptoService();

  const mockRealm: Realm = {
    id: 'realm-1',
    name: 'test-realm',
    displayName: 'Test Realm',
    enabled: true,
    accessTokenLifespan: 300,
    refreshTokenLifespan: 1800,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Realm;

  const createDto = {
    alias: 'google',
    displayName: 'Google',
    clientId: 'google-client-id',
    clientSecret: 'google-client-secret',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
  };

  const mockIdp = {
    id: 'idp-1',
    realmId: 'realm-1',
    alias: 'google',
    displayName: 'Google',
    enabled: true,
    providerType: 'oidc',
    clientId: 'google-client-id',
    clientSecret: 'google-client-secret',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    jwksUrl: null,
    issuer: null,
    defaultScopes: 'openid email profile',
    trustEmail: false,
    linkOnly: false,
    syncUserProfile: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    service = new IdentityProvidersService(prisma as any, crypto);
  });

  describe('create', () => {
    it('should create a new identity provider with provided values', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue(mockIdp);

      const result = await service.create(mockRealm, createDto);

      expect(result).toEqual(mockIdp);
      expect(prisma.identityProvider.findUnique).toHaveBeenCalledWith({
        where: { realmId_alias: { realmId: 'realm-1', alias: 'google' } },
      });
      expect(prisma.identityProvider.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          alias: 'google',
          displayName: 'Google',
          clientId: 'google-client-id',
        }),
      });
      // Stored encrypted, never as given.
      const stored = (
        prisma.identityProvider.create.mock.calls[0][0] as {
          data: { clientSecret: string };
        }
      ).data.clientSecret;
      expect(stored).not.toBe('google-client-secret');
      expect(crypto.decrypt(stored)).toBe('google-client-secret');
    });

    it('refuses the placeholder as a new secret', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);
      await expect(
        service.create(mockRealm, {
          ...createDto,
          clientSecret: SECRET_PLACEHOLDER,
        }),
      ).rejects.toThrow(/hidden-value marker/);
      expect(prisma.identityProvider.create).not.toHaveBeenCalled();
    });

    it('should apply default values when optional fields are omitted', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue(mockIdp);

      await service.create(mockRealm, createDto);

      expect(prisma.identityProvider.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          enabled: true,
          providerType: 'oidc',
          defaultScopes: 'openid email profile',
          trustEmail: false,
          linkOnly: false,
          syncUserProfile: true,
        }),
      });
    });

    it('should respect explicit optional values when provided', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue(mockIdp);

      await service.create(mockRealm, {
        ...createDto,
        enabled: false,
        providerType: 'OAuth2',
        defaultScopes: 'openid',
        trustEmail: true,
        linkOnly: true,
        syncUserProfile: false,
      });

      expect(prisma.identityProvider.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          enabled: false,
          providerType: 'oauth2',
          defaultScopes: 'openid',
          trustEmail: true,
          linkOnly: true,
          syncUserProfile: false,
        }),
      });
    });

    it('should throw ConflictException when alias already exists in realm', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);

      await expect(service.create(mockRealm, createDto)).rejects.toThrow(
        ConflictException,
      );

      expect(prisma.identityProvider.create).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('should return all identity providers for the realm', async () => {
      const idps = [mockIdp];
      prisma.identityProvider.findMany.mockResolvedValue(idps);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual(idps);
      expect(prisma.identityProvider.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        select: expect.objectContaining({
          id: true,
          alias: true,
          displayName: true,
          enabled: true,
          providerType: true,
        }),
      });
    });

    it('should return an empty array when no identity providers exist', async () => {
      prisma.identityProvider.findMany.mockResolvedValue([]);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual([]);
    });
  });

  describe('findByAlias', () => {
    it('should return the identity provider when found', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);

      const result = await service.findByAlias(mockRealm, 'google');

      expect(result).toEqual(mockIdp);
      expect(prisma.identityProvider.findUnique).toHaveBeenCalledWith({
        where: { realmId_alias: { realmId: 'realm-1', alias: 'google' } },
      });
    });

    it('should throw NotFoundException when alias does not exist', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);

      await expect(
        service.findByAlias(mockRealm, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('update', () => {
    it('should update and return the identity provider', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);
      const updatedIdp = { ...mockIdp, displayName: 'Google SSO' };
      prisma.identityProvider.update.mockResolvedValue(updatedIdp);

      const result = await service.update(mockRealm, 'google', {
        displayName: 'Google SSO',
      });

      expect(result).toEqual(updatedIdp);
      expect(prisma.identityProvider.update).toHaveBeenCalledWith({
        where: { realmId_alias: { realmId: 'realm-1', alias: 'google' } },
        data: { displayName: 'Google SSO' },
      });
    });

    it.each(['', null, '   '])('restores the default scopes when given %j', async (defaultScopes) => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);
      prisma.identityProvider.update.mockResolvedValue(mockIdp);

      await service.update(mockRealm, 'google', { defaultScopes });

      expect(prisma.identityProvider.update).toHaveBeenCalledWith({
        where: { realmId_alias: { realmId: 'realm-1', alias: 'google' } },
        data: expect.objectContaining({ defaultScopes: 'openid email profile' }),
      });
    });

    it('keeps the stored secret when the placeholder is sent back', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);
      prisma.identityProvider.update.mockResolvedValue(mockIdp);

      await service.update(mockRealm, 'google', {
        clientSecret: SECRET_PLACEHOLDER,
        displayName: 'G',
      });

      const data = (
        prisma.identityProvider.update.mock.calls[0][0] as {
          data: Record<string, unknown>;
        }
      ).data;
      expect(data['clientSecret']).toBeUndefined();
      expect(data['displayName']).toBe('G');
    });

    it('encrypts a new secret on update', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);
      prisma.identityProvider.update.mockResolvedValue(mockIdp);

      await service.update(mockRealm, 'google', { clientSecret: 'rotated' });

      const data = (
        prisma.identityProvider.update.mock.calls[0][0] as {
          data: { clientSecret: string };
        }
      ).data;
      expect(crypto.decrypt(data.clientSecret)).toBe('rotated');
    });

    it('refuses a secret typed after the placeholder', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);
      await expect(
        service.update(mockRealm, 'google', {
          clientSecret: `${SECRET_PLACEHOLDER}abc`,
        }),
      ).rejects.toThrow(/hidden-value marker/);
    });

    it('should throw NotFoundException when identity provider does not exist', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);

      await expect(
        service.update(mockRealm, 'nonexistent', { displayName: 'X' }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.identityProvider.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should delete the identity provider', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);
      prisma.identityProvider.delete.mockResolvedValue(mockIdp);

      const result = await service.remove(mockRealm, 'google');

      expect(result).toEqual(mockIdp);
      expect(prisma.identityProvider.delete).toHaveBeenCalledWith({
        where: { realmId_alias: { realmId: 'realm-1', alias: 'google' } },
      });
    });

    it('should throw NotFoundException when identity provider does not exist', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);

      await expect(service.remove(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );

      expect(prisma.identityProvider.delete).not.toHaveBeenCalled();
    });
  });

  describe('SAML identity providers', () => {
    let cert: string;
    beforeAll(async () => {
      cert = (await makeFakeIdp()).certificatePem;
    });
    const samlConfig = () => ({
      entityId: 'https://idp.example.com/saml',
      ssoUrl: 'https://idp.example.com/sso',
      signingCertificates: [cert],
    });

    it('creates a SAML provider: normalized config, OAuth columns empty', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue(mockIdp);
      await service.create(mockRealm, {
        alias: 'okta',
        providerType: 'SAML',
        samlConfig: samlConfig(),
      } as any);
      const data = (
        prisma.identityProvider.create.mock.calls[0][0] as {
          data: Record<string, any>;
        }
      ).data;
      expect(data).toMatchObject({
        providerType: 'saml',
        clientId: '',
        authorizationUrl: '',
        tokenUrl: '',
        defaultScopes: '',
      });
      expect(data['samlConfig']).toMatchObject({
        entityId: 'https://idp.example.com/saml',
        wantAssertionsSigned: true,
        allowSha1: false,
      });
    });

    it('refuses a SAML provider with an unusable config', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);
      await expect(
        service.create(mockRealm, {
          alias: 'okta',
          providerType: 'saml',
          samlConfig: { ssoUrl: 'http://idp.example.com/sso' },
        } as any),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.identityProvider.create).not.toHaveBeenCalled();
    });

    it('refuses samlConfig on an OIDC provider', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(null);
      await expect(
        service.create(mockRealm, { ...createDto, samlConfig: samlConfig() }),
      ).rejects.toThrow(/applies to providerType 'saml' only/);
    });

    it('switching an OIDC provider to SAML needs a full config', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue(mockIdp);
      await expect(
        service.update(mockRealm, 'google', { providerType: 'saml' }),
      ).rejects.toThrow(BadRequestException);
      prisma.identityProvider.update.mockResolvedValue(mockIdp);
      await service.update(mockRealm, 'google', {
        providerType: 'saml',
        samlConfig: samlConfig(),
      });
      expect(
        (prisma.identityProvider.update.mock.calls[0][0] as any).data,
      ).toMatchObject({ providerType: 'saml', clientId: '', tokenUrl: '' });
    });

    it('an update of a SAML provider keeps its config unless a new one is sent', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue({
        ...mockIdp,
        providerType: 'saml',
        samlConfig: samlConfig(),
      });
      prisma.identityProvider.update.mockResolvedValue(mockIdp);
      await service.update(mockRealm, 'okta', { enabled: false });
      const data = (prisma.identityProvider.update.mock.calls[0][0] as any)
        .data;
      expect(data.enabled).toBe(false);
      expect(data.samlConfig).toBeUndefined();
    });

    it('switching a SAML provider to OIDC needs its endpoints', async () => {
      prisma.identityProvider.findUnique.mockResolvedValue({
        ...mockIdp,
        providerType: 'saml',
      });
      await expect(
        service.update(mockRealm, 'okta', { providerType: 'oidc' }),
      ).rejects.toThrow(/required to change a SAML identity provider/);
      // The console sends the hidden-secret placeholder back: still no secret.
      await expect(
        service.update(mockRealm, 'okta', {
          providerType: 'oidc',
          clientId: 'c',
          clientSecret: SECRET_PLACEHOLDER,
          authorizationUrl: 'https://idp/auth',
          tokenUrl: 'https://idp/token',
        }),
      ).rejects.toThrow(/clientSecret required/);
    });

    it('adds the SP endpoints to a SAML provider', () => {
      process.env['BASE_URL'] = 'https://iam.example.com';
      expect(
        service.withSpEndpoints(mockRealm, {
          alias: 'okta',
          providerType: 'saml',
        }).samlSp,
      ).toEqual({
        entityId:
          'https://iam.example.com/realms/test-realm/broker/okta/saml/metadata',
        acsUrl:
          'https://iam.example.com/realms/test-realm/broker/okta/saml/acs',
        metadataUrl:
          'https://iam.example.com/realms/test-realm/broker/okta/saml/metadata',
        sloUrl:
          'https://iam.example.com/realms/test-realm/broker/okta/saml/slo',
      });
      delete process.env['BASE_URL'];
    });

    it('reads pasted metadata, and refuses a private or non-https metadata URL', async () => {
      const fields = await service.readSamlMetadata({
        xml: '<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://idp"><IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://idp/sso"/></IDPSSODescriptor></EntityDescriptor>',
      });
      expect(fields).toMatchObject({
        entityId: 'https://idp',
        ssoUrl: 'https://idp/sso',
        ssoBinding: 'post',
      });
      await expect(
        service.readSamlMetadata({ url: 'https://127.0.0.1/metadata' }),
      ).rejects.toThrow(/not allowed/);
      await expect(
        service.readSamlMetadata({ url: 'http://idp.example.com/metadata' }),
      ).rejects.toThrow(/https/);
    });
  });

  describe('CreateIdentityProviderDto', () => {
    const errors = async (body: Record<string, unknown>) =>
      (await validate(plainToInstance(CreateIdentityProviderDto, body))).map(
        (e) => e.property,
      );

    it('needs the OAuth fields for oidc only', async () => {
      expect(await errors({ alias: 'g', providerType: 'oidc' })).toEqual(
        expect.arrayContaining([
          'clientId',
          'clientSecret',
          'authorizationUrl',
          'tokenUrl',
        ]),
      );
      const cert = (await makeFakeIdp()).certificatePem;
      expect(
        await errors({
          alias: 'okta',
          providerType: 'saml',
          samlConfig: {
            entityId: 'https://idp',
            ssoUrl: 'https://idp/sso',
            signingCertificates: [cert],
          },
        }),
      ).toEqual([]);
    });

    it('validates samlConfig with the shared validator', async () => {
      expect(
        await errors({ alias: 'okta', providerType: 'saml', samlConfig: {} }),
      ).toEqual(['samlConfig']);
      expect(await errors({ alias: 'okta', providerType: 'saml' })).toEqual([
        'samlConfig',
      ]);
    });
  });
});
