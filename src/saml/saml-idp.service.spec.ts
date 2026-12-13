import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { deflateRawSync, deflateSync } from 'zlib';
import type { Realm, SamlServiceProvider, User } from '@prisma/client';
import { SamlIdpService } from './saml-idp.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('SamlIdpService', () => {
  let service: SamlIdpService;
  let prisma: MockPrismaService;
  let crypto: {
    sha256: jest.Mock;
    generateSecret: jest.Mock;
    hashPassword: jest.Mock;
    verifyPassword: jest.Mock;
  };

  // Real RSA keys for signing tests
  let publicKey: string;
  let privateKey: string;

  beforeAll(() => {
    const keyPair = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    publicKey = keyPair.publicKey;
    privateKey = keyPair.privateKey;
  });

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

  const mockUser: User = {
    id: 'user-1',
    realmId: 'realm-1',
    username: 'jdoe',
    email: 'jdoe@example.com',
    emailVerified: true,
    firstName: 'John',
    lastName: 'Doe',
    enabled: true,
    passwordHash: 'hashed',
    federationLink: null,
    passwordChangedAt: null,
    lockedUntil: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as User;

  const mockSp: SamlServiceProvider = {
    id: 'sp-1',
    realmId: 'realm-1',
    entityId: 'https://sp.example.com',
    name: 'Test SP',
    enabled: true,
    acsUrl: 'https://sp.example.com/acs',
    sloUrl: null,
    certificate: null,
    nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    signAssertions: false,
    signResponses: false,
    attributeStatements: {},
    validRedirectUris: [],
    sloBinding: 'redirect',
    frontchannelLogout: true,
    signatureAlgorithm: 'rsa-sha256',
    idpInitiatedSsoEnabled: false,
    idpInitiatedSsoUrlName: null,
    idpInitiatedSsoRelayState: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockSigningKey = {
    id: 'key-1',
    realmId: 'realm-1',
    kid: 'kid-1',
    algorithm: 'RS256',
    publicKey: '',
    privateKey: '',
    active: true,
    createdAt: new Date(),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    crypto = {
      sha256: jest.fn(),
      generateSecret: jest.fn(),
      hashPassword: jest.fn(),
      verifyPassword: jest.fn(),
    };
    service = new SamlIdpService(
      lookupsBackedBy(prisma as any) as any,
      prisma as any,
      crypto as any,
      { isLeader: () => true } as any,
    );
  });

  // ─── validateAuthnRequest ──────────────────────────────

  describe('validateAuthnRequest', () => {
    const makeAuthnRequest = (
      issuer: string,
      id: string,
      acsUrl: string,
    ): string =>
      `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="${id}" AssertionConsumerServiceURL="${acsUrl}" Version="2.0">` +
      `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${issuer}</saml:Issuer>` +
      `</samlp:AuthnRequest>`;

    it('should parse a valid base64 plain-XML AuthnRequest', async () => {
      const xml = makeAuthnRequest(
        'https://sp.example.com',
        '_req123',
        'https://sp.example.com/acs',
      );
      const encoded = Buffer.from(xml, 'utf-8').toString('base64');

      const result = await service.validateAuthnRequest(encoded);

      expect(result.issuer).toBe('https://sp.example.com');
      expect(result.id).toBe('_req123');
      expect(result.acsUrl).toBe('https://sp.example.com/acs');
    });

    it('should parse a DEFLATE-compressed AuthnRequest', async () => {
      const xml = makeAuthnRequest(
        'https://sp.example.com',
        '_deflated1',
        'https://sp.example.com/acs',
      );
      const compressed = deflateSync(Buffer.from(xml, 'utf-8'));
      const encoded = compressed.toString('base64');

      const result = await service.validateAuthnRequest(encoded);

      expect(result.issuer).toBe('https://sp.example.com');
      expect(result.id).toBe('_deflated1');
      expect(result.acsUrl).toBe('https://sp.example.com/acs');
    });

    it('refuses a compressed request that inflates past the size limit (decompression bomb)', async () => {
      // About 4 MB of XML that compresses to a few kilobytes.
      const bomb = deflateSync(
        Buffer.from(`<a>${'x'.repeat(4 * 1024 * 1024)}</a>`, 'utf-8'),
      );
      expect(bomb.length).toBeLessThan(64 * 1024);

      await expect(
        service.validateAuthnRequest(bomb.toString('base64')),
      ).rejects.toThrow(
        new BadRequestException('SAMLRequest exceeds maximum allowed size'),
      );
    });

    it('should throw BadRequestException when Issuer is missing', async () => {
      const xml =
        '<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_noissuer">' +
        '</samlp:AuthnRequest>';
      const encoded = Buffer.from(xml, 'utf-8').toString('base64');

      await expect(service.validateAuthnRequest(encoded)).rejects.toThrow(
        new BadRequestException('AuthnRequest missing Issuer'),
      );
    });

    it('should throw BadRequestException for invalid base64/garbage input', async () => {
      await expect(
        service.validateAuthnRequest('!!!not-valid-base64!!!'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should parse a raw-DEFLATE AuthnRequest (HTTP-Redirect binding)', async () => {
      const xml = makeAuthnRequest(
        'https://sp.example.com',
        '_raw1',
        'https://sp.example.com/acs',
      );
      const encoded = deflateRawSync(Buffer.from(xml, 'utf-8')).toString(
        'base64',
      );

      const result = await service.validateAuthnRequest(encoded);

      expect(result.id).toBe('_raw1');
      expect(result.issuer).toBe('https://sp.example.com');
    });

    it('refuses a raw-DEFLATE decompression bomb', async () => {
      const bomb = deflateRawSync(
        Buffer.from(`<a>${'x'.repeat(4 * 1024 * 1024)}</a>`, 'utf-8'),
      );
      await expect(
        service.validateAuthnRequest(bomb.toString('base64')),
      ).rejects.toThrow(
        new BadRequestException('SAMLRequest exceeds maximum allowed size'),
      );
    });

    it('refuses a request without an ID', async () => {
      const xml =
        '<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" Version="2.0">' +
        '<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">https://sp.example.com</saml:Issuer>' +
        '</samlp:AuthnRequest>';
      await expect(
        service.validateAuthnRequest(Buffer.from(xml).toString('base64')),
      ).rejects.toThrow(new BadRequestException('AuthnRequest missing ID'));
    });
  });

  // ─── createSamlResponse ────────────────────────────────

  describe('createSamlResponse', () => {
    beforeEach(() => {
      process.env['BASE_URL'] = 'https://auth.example.com';
    });

    afterEach(() => {
      delete process.env['BASE_URL'];
    });

    it('should return a base64 string with correct Issuer, NameID, and AudienceRestriction', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const result = await service.createSamlResponse(
        mockRealm,
        mockSp,
        mockUser,
      );

      expect(typeof result).toBe('string');
      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain(
        `https://auth.example.com/realms/${mockRealm.name}`,
      );
      expect(xml).toContain(mockUser.email);
      expect(xml).toContain(mockSp.entityId);
      expect(xml).toContain('AudienceRestriction');
    });

    it('should include InResponseTo when provided', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const result = await service.createSamlResponse(
        mockRealm,
        mockSp,
        mockUser,
        '_inresponseto123',
      );

      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain('InResponseTo="_inresponseto123"');
    });

    it('names the ACS URL it is posted to as Recipient and Destination', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });
      const alternate = 'https://sp.example.com/saml/acs-alternate';

      const result = await service.createSamlResponse(
        mockRealm,
        mockSp,
        mockUser,
        '_req',
        alternate,
      );
      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain(`Recipient="${alternate}"`);
      expect(xml).toContain(`Destination="${alternate}"`);

      const byDefault = Buffer.from(
        await service.createSamlResponse(mockRealm, mockSp, mockUser, '_req'),
        'base64',
      ).toString('utf-8');
      expect(byDefault).toContain(`Recipient="${mockSp.acsUrl}"`);
    });

    it('should not include InResponseTo when not provided', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const result = await service.createSamlResponse(
        mockRealm,
        mockSp,
        mockUser,
      );

      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).not.toContain('InResponseTo');
    });

    it('should throw BadRequestException when no signing key exists', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      await expect(
        service.createSamlResponse(mockRealm, mockSp, mockUser),
      ).rejects.toThrow(
        new BadRequestException('Realm has no active signing key'),
      );
    });

    it('should sign the assertion when signAssertions is true', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const sp = { ...mockSp, signAssertions: true, signResponses: false };
      const result = await service.createSamlResponse(mockRealm, sp, mockUser);

      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain('Signature');
      expect(xml).toContain('SignatureValue');
    });

    it('should sign the response when signResponses is true', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const sp = { ...mockSp, signAssertions: false, signResponses: true };
      const result = await service.createSamlResponse(mockRealm, sp, mockUser);

      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain('Signature');
      expect(xml).toContain('SignatureValue');
    });

    it('should use email as NameID for emailAddress nameIdFormat', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const sp = {
        ...mockSp,
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      };
      const result = await service.createSamlResponse(mockRealm, sp, mockUser);

      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain(`>${mockUser.email}</saml:NameID>`);
    });

    it('should use user id as NameID for persistent nameIdFormat', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const sp = {
        ...mockSp,
        nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
      };
      const result = await service.createSamlResponse(mockRealm, sp, mockUser);

      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain(`>${mockUser.id}</saml:NameID>`);
    });

    it('should include AttributeStatement with user attributes', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });

      const result = await service.createSamlResponse(
        mockRealm,
        mockSp,
        mockUser,
      );

      const xml = Buffer.from(result, 'base64').toString('utf-8');
      expect(xml).toContain('AttributeStatement');
      expect(xml).toContain('Name="email"');
      expect(xml).toContain('Name="firstName"');
      expect(xml).toContain('Name="lastName"');
      expect(xml).toContain('Name="username"');
      expect(xml).toContain('Name="uid"');
      expect(xml).toContain(mockUser.email!);
      expect(xml).toContain(mockUser.firstName!);
      expect(xml).toContain(mockUser.lastName!);
      expect(xml).toContain(mockUser.username);
      expect(xml).toContain(mockUser.id);
    });
  });

  // ─── findSpByEntityId ──────────────────────────────────

  describe('issueSamlResponse', () => {
    const withKey = () =>
      prisma.realmSigningKey.findFirst.mockResolvedValue({
        ...mockSigningKey,
        publicKey,
        privateKey,
      });
    const decode = (b64: string) =>
      Buffer.from(b64, 'base64').toString('utf-8');

    it('carries the SessionIndex it is given, and reports the NameID it sent', async () => {
      withKey();
      const issued = await service.issueSamlResponse(
        mockRealm,
        mockSp,
        mockUser,
        {
          sessionIndex: '_session-1',
        },
      );
      expect(issued.sessionIndex).toBe('_session-1');
      expect(issued.nameId).toBe(mockUser.email);
      expect(issued.nameIdFormat).toBe(mockSp.nameIdFormat);
      expect(decode(issued.samlResponse)).toContain(
        'SessionIndex="_session-1"',
      );
    });

    it('uses the username fallback when a negotiated email format has no email', async () => {
      withKey();
      const issued = await service.issueSamlResponse(
        mockRealm,
        {
          ...mockSp,
          nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
        },
        { ...mockUser, email: null },
        { nameIdFormat: mockSp.nameIdFormat },
      );
      expect(issued.nameId).toBe(mockUser.username);
      expect(issued.nameIdFormat).toBe(mockSp.nameIdFormat);
      expect(decode(issued.samlResponse)).toContain(
        `<saml:NameID Format="${mockSp.nameIdFormat}">${mockUser.username}</saml:NameID>`,
      );
    });

    it('is unsolicited without a request: no InResponseTo anywhere', async () => {
      withKey();
      const issued = await service.issueSamlResponse(
        mockRealm,
        mockSp,
        mockUser,
        {
          inResponseTo: null,
        },
      );
      expect(decode(issued.samlResponse)).not.toContain('InResponseTo');
      expect(issued.sessionIndex).toMatch(/^_/);
    });

    it('signs with RSA-SHA512 when the service provider asks for it, the signature after the Issuer', async () => {
      withKey();
      const sp = {
        ...mockSp,
        signAssertions: true,
        signResponses: true,
        signatureAlgorithm: 'rsa-sha512',
      };
      const xml = decode(
        (await service.issueSamlResponse(mockRealm, sp, mockUser)).samlResponse,
      );
      expect(xml).toContain(
        'Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha512"',
      );
      expect(xml).toContain(
        'Algorithm="http://www.w3.org/2001/04/xmlenc#sha512"',
      );
      const certificates = [
        ...xml.matchAll(/<X509Certificate>([^<]+)<\/X509Certificate>/g),
      ];
      expect(certificates).toHaveLength(2);
      for (const [, body] of certificates) {
        const certificate = new X509Certificate(Buffer.from(body, 'base64'));
        expect(
          certificate.publicKey.export({ type: 'spki', format: 'pem' }),
        ).toBe(publicKey);
      }
      // The schema puts ds:Signature right after saml:Issuer.
      expect(xml).toMatch(/<\/saml:Issuer><Signature /);
      expect(xml).not.toMatch(/<\/Signature><\/saml:Assertion>/);
    });
  });

  describe('readSpMetadata', () => {
    it('reads pasted metadata', async () => {
      const result = await service.readSpMetadata({
        xml: `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://sp.example.com"><md:SPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://sp.example.com/acs" index="0"/></md:SPSSODescriptor></md:EntityDescriptor>`,
      });
      expect(result.fields.entityId).toBe('https://sp.example.com');
      expect(result.fields.acsUrl).toBe('https://sp.example.com/acs');
    });

    it('refuses metadata it cannot use with a 400', async () => {
      await expect(
        service.readSpMetadata({ xml: '<x/>' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.readSpMetadata({})).rejects.toThrow(
        'Send the metadata XML or its URL.',
      );
      await expect(
        service.readSpMetadata({ url: 'http://sp.example.com/metadata' }),
      ).rejects.toThrow('The metadata URL must be an https URL');
    });
  });

  describe('findSpByEntityId', () => {
    it('should return the SP when found', async () => {
      prisma.samlServiceProvider.findUnique.mockResolvedValue(mockSp);

      const result = await service.findSpByEntityId(
        'realm-1',
        'https://sp.example.com',
      );

      expect(result).toEqual(mockSp);
      expect(prisma.samlServiceProvider.findUnique).toHaveBeenCalledWith({
        where: {
          realmId_entityId: {
            realmId: 'realm-1',
            entityId: 'https://sp.example.com',
          },
        },
      });
    });

    it('should return null when SP is not found', async () => {
      prisma.samlServiceProvider.findUnique.mockResolvedValue(null);

      const result = await service.findSpByEntityId(
        'realm-1',
        'https://nonexistent.com',
      );

      expect(result).toBeNull();
    });
  });

  // ─── createSp ──────────────────────────────────────────

  describe('createSp', () => {
    it('should create and return a SAML service provider', async () => {
      prisma.samlServiceProvider.create.mockResolvedValue(mockSp);

      const data = {
        entityId: 'https://sp.example.com',
        name: 'Test SP',
        acsUrl: 'https://sp.example.com/acs',
        sloUrl: null,
        certificate: null,
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        signAssertions: false,
        signResponses: false,
        validRedirectUris: [],
      };

      const result = await service.createSp(mockRealm, data);

      expect(result).toEqual(mockSp);
      expect(prisma.samlServiceProvider.create).toHaveBeenCalledWith({
        data: {
          realmId: mockRealm.id,
          entityId: data.entityId,
          name: data.name,
          enabled: true,
          acsUrl: data.acsUrl,
          sloUrl: data.sloUrl,
          sloBinding: 'redirect',
          frontchannelLogout: true,
          signatureAlgorithm: 'rsa-sha256',
          idpInitiatedSsoEnabled: false,
          idpInitiatedSsoUrlName: null,
          idpInitiatedSsoRelayState: null,
          certificate: data.certificate,
          nameIdFormat: data.nameIdFormat,
          signAssertions: data.signAssertions,
          signResponses: data.signResponses,
          validRedirectUris: data.validRedirectUris,
        },
      });
    });
  });

  // ─── findAllSps ────────────────────────────────────────

  describe('findAllSps', () => {
    it('should return all SPs for a realm ordered by createdAt', async () => {
      const sps = [mockSp, { ...mockSp, id: 'sp-2', name: 'Other SP' }];
      prisma.samlServiceProvider.findMany.mockResolvedValue(sps);

      const result = await service.findAllSps(mockRealm);

      expect(result).toEqual(sps);
      expect(prisma.samlServiceProvider.findMany).toHaveBeenCalledWith({
        where: { realmId: mockRealm.id },
        orderBy: { createdAt: 'asc' },
      });
    });
  });

  // ─── findSpById ────────────────────────────────────────

  describe('findSpById', () => {
    it('should return SP when found', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(mockSp);

      const result = await service.findSpById(mockRealm, 'sp-1');

      expect(result).toEqual(mockSp);
      expect(prisma.samlServiceProvider.findFirst).toHaveBeenCalledWith({
        where: { id: 'sp-1', realmId: mockRealm.id },
      });
    });

    it('should return null when SP is not found', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(null);

      const result = await service.findSpById(mockRealm, 'nonexistent');

      expect(result).toBeNull();
    });
  });

  // ─── updateSp ──────────────────────────────────────────

  describe('updateSp', () => {
    it('should update and return the SP', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(mockSp);
      const updated = { ...mockSp, name: 'Updated SP' };
      prisma.samlServiceProvider.update.mockResolvedValue(updated);

      const result = await service.updateSp(mockRealm, 'sp-1', {
        name: 'Updated SP',
      });

      expect(result).toEqual(updated);
      expect(prisma.samlServiceProvider.update).toHaveBeenCalledWith({
        where: { id: 'sp-1' },
        data: { name: 'Updated SP' },
      });
    });

    it('updates the Single Logout and IdP-initiated SSO settings', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(mockSp);
      prisma.samlServiceProvider.update.mockResolvedValue(mockSp);

      await service.updateSp(mockRealm, 'sp-1', {
        enabled: false,
        sloBinding: 'post',
        frontchannelLogout: false,
        signatureAlgorithm: 'rsa-sha512',
        idpInitiatedSsoEnabled: true,
        idpInitiatedSsoUrlName: 'my-app',
        idpInitiatedSsoRelayState: '/start',
      });
      expect(prisma.samlServiceProvider.update).toHaveBeenCalledWith({
        where: { id: 'sp-1' },
        data: {
          enabled: false,
          sloBinding: 'post',
          frontchannelLogout: false,
          signatureAlgorithm: 'rsa-sha512',
          idpInitiatedSsoEnabled: true,
          idpInitiatedSsoUrlName: 'my-app',
          idpInitiatedSsoRelayState: '/start',
        },
      });
    });

    it('refuses IdP-initiated SSO without a link name', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(mockSp);
      await expect(
        service.updateSp(mockRealm, 'sp-1', { idpInitiatedSsoEnabled: true }),
      ).rejects.toThrow('idpInitiatedSsoUrlName is required');
      // Clearing the name of a provider that has it on is refused too.
      prisma.samlServiceProvider.findFirst.mockResolvedValue({
        ...mockSp,
        idpInitiatedSsoEnabled: true,
        idpInitiatedSsoUrlName: 'x',
      });
      await expect(
        service.updateSp(mockRealm, 'sp-1', { idpInitiatedSsoUrlName: null }),
      ).rejects.toThrow('idpInitiatedSsoUrlName is required');
      expect(prisma.samlServiceProvider.update).not.toHaveBeenCalled();
    });

    it('reports a link name another provider uses as a conflict', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(mockSp);
      prisma.samlServiceProvider.update.mockRejectedValue({
        code: 'P2002',
        meta: { target: ['realm_id', 'idp_initiated_sso_url_name'] },
      });
      await expect(
        service.updateSp(mockRealm, 'sp-1', {
          idpInitiatedSsoUrlName: 'taken',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('should throw BadRequestException when SP is not found', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(null);

      await expect(
        service.updateSp(mockRealm, 'nonexistent', { name: 'X' }),
      ).rejects.toThrow(
        new BadRequestException('SAML service provider not found'),
      );
    });
  });

  // ─── deleteSp ──────────────────────────────────────────

  describe('deleteSp', () => {
    it('should delete the SP', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(mockSp);
      prisma.samlServiceProvider.delete.mockResolvedValue(mockSp);

      const result = await service.deleteSp(mockRealm, 'sp-1');

      expect(result).toEqual(mockSp);
      expect(prisma.samlServiceProvider.delete).toHaveBeenCalledWith({
        where: { id: 'sp-1' },
      });
    });

    it('should throw BadRequestException when SP is not found', async () => {
      prisma.samlServiceProvider.findFirst.mockResolvedValue(null);

      await expect(service.deleteSp(mockRealm, 'nonexistent')).rejects.toThrow(
        new BadRequestException('SAML service provider not found'),
      );
    });
  });
});
