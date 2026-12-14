import { BadRequestException } from '@nestjs/common';
import { RealmExportService } from './realm-export.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { openCredentials } from './export/credentials-envelope.js';
import { totpSecret } from '../mfa/totp-secret.js';

/** Every findMany resolves to the model's rows; the realm is found. */
function fakePrisma(rows: Record<string, unknown[]>, realm: unknown) {
  const models = new Map<string, Record<string, jest.Mock>>();
  return new Proxy(
    {},
    {
      get(_target, model: string) {
        let m = models.get(model);
        if (!m) {
          m = {
            findMany: jest.fn().mockResolvedValue(rows[model] ?? []),
            findUnique: jest
              .fn()
              .mockResolvedValue(model === 'realm' ? realm : null),
          };
          models.set(model, m);
        }
        return m;
      },
    },
  ) as any;
}

describe('RealmExportService credentials', () => {
  const crypto = new CryptoService();
  const PASSPHRASE = 'move this realm safely';
  const realm = { id: 'realm-1', name: 'test-realm', browserFlowId: null };
  const users = [
    {
      id: 'u1',
      username: 'alice',
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA',
      passwordAlgorithm: 'argon2',
      passwordChangedAt: new Date('2026-11-01T10:00:00.000Z'),
      passwordChangeRequired: true,
      userRoles: [],
      userGroups: [],
      userCredentials: [
        {
          type: 'totp',
          secretKey: totpSecret.forCreate(crypto, 'JBSWY3DPEHPK3PXP'),
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
        },
      ],
    },
    {
      id: 'u2',
      username: 'bob',
      passwordHash: null,
      passwordAlgorithm: 'argon2',
      passwordChangedAt: null,
      userRoles: [],
      userGroups: [],
      userCredentials: [
        {
          type: 'totp',
          secretKey: 'not base32!',
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
        },
      ],
    },
    {
      id: 'u3',
      username: 'carol',
      passwordHash: null,
      passwordAlgorithm: 'argon2',
      passwordChangedAt: null,
      userRoles: [],
      userGroups: [],
      // Email codes as a second factor: exported as a flag, no secret.
      userCredentials: [
        {
          type: 'email',
          secretKey: '',
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
        },
      ],
    },
  ];
  const service = () =>
    new RealmExportService(fakePrisma({ user: users }, realm), crypto);

  it('leaves credentials out without a passphrase, as before', async () => {
    const out = await service().exportRealm('test-realm', {
      includeUsers: true,
    });
    expect(out['credentials']).toBeUndefined();
    const json = JSON.stringify(out);
    expect(json).not.toContain('argon2id');
    expect(json).not.toContain('passwordHash');
  });

  it('encrypts password hashes and authenticator seeds with the passphrase', async () => {
    const result = await service().exportRealmWithResult('test-realm', {
      credentialsPassphrase: PASSPHRASE,
    });
    const out = result.data;
    // Users come with their credentials even without includeUsers.
    expect(out['usersIncluded']).toBe(true);
    expect((out['users'] as unknown[]).length).toBe(3);
    // Neither the hash nor the seed is readable in the file.
    const json = JSON.stringify(out);
    expect(json).not.toContain('argon2id');
    expect(json).not.toContain('JBSWY3DPEHPK3PXP');
    expect(json).not.toContain(PASSPHRASE);

    expect(await openCredentials(out['credentials'], PASSPHRASE)).toEqual({
      users: [
        {
          username: 'alice',
          password: {
            hash: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA',
            algorithm: 'argon2',
            changedAt: '2026-11-01T10:00:00.000Z',
            changeRequired: true,
          },
          totp: {
            secret: 'JBSWY3DPEHPK3PXP',
            algorithm: 'SHA1',
            digits: 6,
            period: 30,
          },
        },
        { username: 'carol', emailOtp: true },
      ],
    });
    expect(result.credentialUsers).toBe(2);
    expect(result.realmId).toBe('realm-1');
    // bob's seed cannot be read here: named, not exported.
    expect(out['omitted']).toContainEqual(
      expect.objectContaining({ type: 'credential', key: 'bob' }),
    );
  });

  it('refuses a short passphrase', async () => {
    await expect(
      service().exportRealmWithResult('test-realm', {
        credentialsPassphrase: 'short',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
