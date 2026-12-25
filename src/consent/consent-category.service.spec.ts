import type { Realm } from '@prisma/client';
import { createMockPrismaService } from '../prisma/prisma.mock.js';
import { ConsentCategoryService } from './consent-category.service.js';

describe('consent policy publication', () => {
  it('publishes and projects the first version without exposing policy internals', async () => {
    const prisma = createMockPrismaService();
    const service = new ConsentCategoryService(prisma as never);
    const realm = { id: 'realm' } as Realm;
    const input = { key: 'email', displayName: 'Email', policyVersion: ' v1 ' };
    const row = { key: input.key, policies: [{ version: 'v1' }] };
    prisma.consentCategory.create.mockResolvedValue(row);
    const created = await service.create(realm, input);
    expect(created).toEqual({ key: 'email', policyVersion: 'v1' });
    expect(
      prisma.consentCategory.create.mock.calls[0][0].data.policies.create,
    ).toEqual({ isActive: true, version: 'v1', publishedAt: expect.any(Date) });
    prisma.consentCategory.findMany.mockResolvedValue([
      row,
      { key: 'other', policies: [] },
    ]);
    expect(await service.findAll(realm, true)).toEqual([
      created,
      { key: 'other', policyVersion: null },
    ]);
    expect(prisma.consentCategory.findMany.mock.calls[0][0].where).toEqual({
      realmId: 'realm',
    });
  });
  it('publishes only on a version change and preserves the previous policy', async () => {
    const prisma = createMockPrismaService();
    const realm = { id: 'realm' } as Realm;
    const service = new ConsentCategoryService(prisma as never);
    const stored = { realmId: realm.id, policies: [{ version: 'v1' }] };
    prisma.consentCategory.findUnique.mockResolvedValue(stored);
    prisma.consentCategory.update.mockResolvedValue(stored);
    await service.update(realm, 'id', {
      displayName: 'Email',
      policyVersion: 'v1',
    });
    expect(prisma.consentCategory.update.mock.calls[0][0].data).toEqual({
      displayName: 'Email',
    });
    await service.update(realm, 'id', { policyVersion: 'v2' });
    expect(
      prisma.consentCategory.update.mock.calls[1][0].data.policies,
    ).toMatchObject({
      updateMany: {
        where: { isActive: true, version: { not: 'v2' } },
        data: { isActive: false },
      },
      create: { version: 'v2', isActive: true, publishedAt: expect.any(Date) },
    });
    await expect(
      service.update({ id: 'another' } as Realm, 'id', { policyVersion: 'v3' }),
    ).rejects.toThrow('not found');
  });
});
