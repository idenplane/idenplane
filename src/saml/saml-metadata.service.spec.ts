import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { CryptoService } from '../crypto/crypto.service.js';
import type { Realm } from '@prisma/client';
import { SamlMetadataService } from './saml-metadata.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('SamlMetadataService', () => {
  let service: SamlMetadataService;
  let prisma: MockPrismaService;

  // Real RSA key pair for signing key tests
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

  const baseUrl = 'https://auth.example.com';

  beforeEach(() => {
    prisma = createMockPrismaService();
    prisma.realmSigningKey.findMany.mockResolvedValue([]);
    service = new SamlMetadataService(
      lookupsBackedBy(prisma as any) as any,
      prisma as any,
      new CryptoService(),
    );
  });

  describe('generateMetadata', () => {
    it('should generate valid IdP metadata XML with signing key certificate', async () => {
      const key = {
        id: 'key-1',
        realmId: 'realm-1',
        kid: 'kid-1',
        algorithm: 'RS256',
        publicKey,
        privateKey,
        active: true,
        createdAt: new Date(),
      };
      prisma.realmSigningKey.findMany.mockResolvedValue([
        key,
        { ...key, kid: 'old-key' },
      ]);
      prisma.realmSigningKey.findFirst.mockResolvedValue(key);

      const xml = await service.generateMetadata(mockRealm, baseUrl);

      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain('EntityDescriptor');
      expect(xml).toContain('IDPSSODescriptor');
      expect(xml).toContain('ds:X509Certificate');
      const certs = [
        ...xml.matchAll(/<ds:X509Certificate>([^<]+)<\/ds:X509Certificate>/g),
      ].map(([, body]) => new X509Certificate(Buffer.from(body, 'base64')));
      expect(certs).toHaveLength(2);
      expect(certs[0].raw).toEqual(
        (await service.currentCertificate(mockRealm)).raw,
      );
      const renamed = { ...mockRealm, name: 'renamed-realm' };
      expect((await service.currentCertificate(renamed)).raw).toEqual(
        certs[0].raw,
      );
      expect(await service.generateMetadata(renamed, baseUrl)).toContain(
        `<ds:X509Certificate>${certs[0].raw.toString('base64')}</ds:X509Certificate>`,
      );
      expect(certs[0].subject).toContain(`CN=${mockRealm.id}`);
      expect(certs[1].serialNumber).not.toBe(certs[0].serialNumber);
      for (const cert of certs) {
        expect(cert.publicKey.export({ type: 'spki', format: 'pem' })).toBe(
          publicKey,
        );
      }
    });

    it('omits the key descriptor when no signing key exists', async () => {
      expect(await service.generateMetadata(mockRealm, baseUrl)).not.toContain(
        '<KeyDescriptor',
      );
    });

    it('should contain correct NameIDFormat entries', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      const xml = await service.generateMetadata(mockRealm, baseUrl);

      expect(xml).toContain(
        '<NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</NameIDFormat>',
      );
      expect(xml).toContain(
        '<NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:persistent</NameIDFormat>',
      );
      expect(xml).toContain(
        '<NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:transient</NameIDFormat>',
      );
    });

    it('should set entityID to ${baseUrl}/realms/${realm.name}', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      const xml = await service.generateMetadata(mockRealm, baseUrl);

      expect(xml).toContain(`entityID="${baseUrl}/realms/${mockRealm.name}"`);
    });

    it('should set SSO Location to ${baseUrl}/realms/${realm.name}/protocol/saml', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      const xml = await service.generateMetadata(mockRealm, baseUrl);

      const expectedLocation = `${baseUrl}/realms/${mockRealm.name}/protocol/saml`;
      expect(xml).toContain(`Location="${expectedLocation}"`);
    });

    it('should contain both HTTP-POST and HTTP-Redirect bindings', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      const xml = await service.generateMetadata(mockRealm, baseUrl);

      expect(xml).toContain(
        'Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"',
      );
      expect(xml).toContain(
        'Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"',
      );
    });

    it('uses the JWKS publication order for RSA keys', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      await service.generateMetadata(mockRealm, baseUrl);

      expect(prisma.realmSigningKey.findMany).toHaveBeenCalledWith({
        where: {
          realmId: mockRealm.id,
          algorithm: 'RS256',
          OR: [{ active: true }, { activatesAt: { not: null } }],
        },
        orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
      });
    });
  });
});
