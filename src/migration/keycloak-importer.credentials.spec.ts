import { readFileSync } from 'fs';
import { join } from 'path';
import { KeycloakImporterService } from './keycloak-importer.service.js';
import type { KeycloakRealmExport } from './keycloak-types.js';
import { base32Encode } from './keycloak-credentials.js';

/**
 * Authenticator apps (OTP credentials) and identity provider links
 * (federatedIdentities) of Keycloak users
 * (__fixtures__/keycloak-otp-federated.json).
 */
describe('KeycloakImporterService OTP credentials and federated identities', () => {
  const fixture = (): KeycloakRealmExport =>
    JSON.parse(
      readFileSync(
        join(__dirname, '__fixtures__', 'keycloak-otp-federated.json'),
        'utf8',
      ),
    ) as KeycloakRealmExport;

  let prisma: any;
  let service: KeycloakImporterService;

  beforeEach(() => {
    let userN = 0;
    prisma = {
      realm: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'realm-1' }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        createManyAndReturn: jest.fn(() =>
          Promise.resolve([{ id: `user-${++userN}` }]),
        ),
      },
      userCredential: { create: jest.fn().mockResolvedValue({}) },
      identityProvider: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'idp-1' }),
      },
      federatedIdentity: {
        findFirst: jest.fn().mockResolvedValue(null),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn((cb: (tx: any) => Promise<any>) => cb(prisma)),
    };
    const crypto = {
      encryptSecret: jest.fn((v: string) => (v ? `sealed:${v}` : v)),
      hashPassword: jest.fn().mockResolvedValue('hashed'),
    };
    service = new KeycloakImporterService(prisma, crypto as any);
  });

  const messages = (report: { warnings: Array<{ message: string }> }) =>
    report.warnings.map((w) => w.message);

  it('creates a verified TOTP factor with the Keycloak parameters', async () => {
    const report = await service.importRealm(fixture(), { dryRun: false });

    const seed = base32Encode(Buffer.from('Kx7rPqLm2Nw9TzVb4Y', 'utf8'));
    expect(prisma.userCredential.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-1',
        type: 'totp',
        secretKey: expect.stringMatching(/^sealed:/),
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        verified: true,
      },
    });
    // The seed is stored encrypted, never as is.
    const first = prisma.userCredential.create.mock.calls[0][0].data;
    expect(first.secretKey).not.toBe(seed);
    expect(prisma.userCredential.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-2',
        algorithm: 'SHA256',
        digits: 8,
        period: 60,
      }),
    });
    expect(report.summary.otpCredentials.created).toBe(2);
    expect(messages(report)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^User 'otp-user': OTP credential 'Hardware token' not imported: .*HOTP/,
        ),
        expect.stringMatching(
          /^User 'otp-user': 1 passkey\/WebAuthn credential\(s\) not imported/,
        ),
      ]),
    );
  });

  it('links users to the imported identity provider', async () => {
    const report = await service.importRealm(fixture(), { dryRun: false });

    expect(prisma.federatedIdentity.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.federatedIdentity.createMany).toHaveBeenCalledWith({
      skipDuplicates: true,
      data: {
        userId: 'user-1',
        identityProviderId: 'idp-1',
        externalUserId: 'corp-sub-1001',
        externalUsername: 'otp.user@corp.example',
      },
    });
    expect(report.summary.federatedIdentities).toEqual({
      created: 1,
      skipped: 2,
      failed: 0,
    });
    expect(messages(report)).toEqual(
      expect.arrayContaining([
        "User 'otp-user': link to identity provider 'not-imported' not imported: that identity provider was not imported",
        "User 'sha256-otp-user': link to identity provider 'corp-oidc' not imported: another user is already linked to that external account",
      ]),
    );
  });

  it('links to a provider the realm already has, unless the account is taken', async () => {
    prisma.identityProvider.findFirst.mockResolvedValue({ id: 'idp-old' });
    prisma.federatedIdentity.findFirst.mockResolvedValue({ id: 'link-old' });
    const report = await service.importRealm(fixture(), { dryRun: false });

    expect(prisma.federatedIdentity.findFirst).toHaveBeenCalledWith({
      where: { identityProviderId: 'idp-old', externalUserId: 'corp-sub-1001' },
      select: { id: true },
    });
    expect(prisma.federatedIdentity.createMany).not.toHaveBeenCalled();
    expect(report.summary.federatedIdentities.created).toBe(0);
  });

  it('leaves users that already existed as they are', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: 'existing' });
    const report = await service.importRealm(fixture(), { dryRun: false });

    expect(prisma.userCredential.create).not.toHaveBeenCalled();
    expect(prisma.federatedIdentity.createMany).not.toHaveBeenCalled();
    expect(report.summary.otpCredentials.created).toBe(0);
  });

  it('counts without writing in a dry run', async () => {
    const report = await service.importRealm(fixture(), { dryRun: true });

    expect(prisma.userCredential.create).not.toHaveBeenCalled();
    expect(prisma.federatedIdentity.createMany).not.toHaveBeenCalled();
    expect(report.summary.otpCredentials.created).toBe(2);
    expect(report.summary.federatedIdentities.created).toBe(1);
  });
});
