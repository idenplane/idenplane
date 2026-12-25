import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { RiskPolicyController } from './risk-policy.controller.js';
import { RealmGuard } from '../common/guards/realm.guard.js';

const realm = { id: 'realm-1', name: 'acme' } as Realm;

describe('RiskPolicyController', () => {
  let controller: RiskPolicyController;
  let service: Record<string, jest.Mock>;

  beforeEach(() => {
    service = {
      testPolicy: jest.fn().mockResolvedValue({ matched: false }),
      createPolicy: jest.fn().mockResolvedValue({ id: 'p-1' }),
      findAllPolicies: jest.fn().mockResolvedValue([{ id: 'p-1' }]),
      findPolicyById: jest.fn().mockResolvedValue({ id: 'p-1' }),
      updatePolicy: jest.fn().mockResolvedValue({ id: 'p-1', name: 'n' }),
      deletePolicy: jest.fn().mockResolvedValue(undefined),
      togglePolicy: jest.fn().mockResolvedValue({ id: 'p-1', enabled: false }),
      reorderPolicy: jest.fn().mockResolvedValue({ id: 'p-1', priority: 7 }),
    };
    controller = new RiskPolicyController(service as any);
  });

  it('is protected by RealmGuard', () => {
    const guards = Reflect.getMetadata('__guards__', RiskPolicyController);
    expect(guards).toContain(RealmGuard);
  });

  it('create delegates the realm and body', async () => {
    const dto = {
      name: 'tor',
      conditions: { signal: 'network_context' },
    } as const;
    await expect(controller.create(realm, dto)).resolves.toEqual({ id: 'p-1' });
    expect(service.createPolicy).toHaveBeenCalledWith(realm, dto);
  });

  it('requires sessions:read from a scoped key for session tests only', async () => {
    const permissions = new Set(['authentication:write']);
    const request = { adminPrincipal: { apiKey: { permissions } } } as any;
    const dto = { policyId: 'p-1', sessionId: 's-1' };
    expect(() => controller.test(realm, dto, request)).toThrow(
      ForbiddenException,
    );
    expect(service.testPolicy).not.toHaveBeenCalled();
    await controller.test(realm, { policyId: 'p-1', signals: [] }, request);
    permissions.add('sessions:read');
    await controller.test(realm, dto, request);
    expect(service.testPolicy).toHaveBeenLastCalledWith(realm, dto);
  });

  it('findAll delegates the realm', async () => {
    await expect(controller.findAll(realm)).resolves.toEqual([{ id: 'p-1' }]);
    expect(service.findAllPolicies).toHaveBeenCalledWith(realm);
  });

  it('findOne delegates the id and propagates NotFound', async () => {
    await expect(controller.findOne(realm, 'p-1')).resolves.toEqual({
      id: 'p-1',
    });
    expect(service.findPolicyById).toHaveBeenCalledWith(realm, 'p-1');

    service.findPolicyById.mockRejectedValue(new NotFoundException('x'));
    await expect(controller.findOne(realm, 'p-x')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('update delegates id and body', async () => {
    const dto = { name: 'n' };
    await expect(controller.update(realm, 'p-1', dto)).resolves.toEqual({
      id: 'p-1',
      name: 'n',
    });
    expect(service.updatePolicy).toHaveBeenCalledWith(realm, 'p-1', dto);
  });

  it('remove delegates the id', async () => {
    await expect(controller.remove(realm, 'p-1')).resolves.toBeUndefined();
    expect(service.deletePolicy).toHaveBeenCalledWith(realm, 'p-1');
  });

  it('toggle passes body.enabled', async () => {
    await controller.toggle(realm, 'p-1', { enabled: false });
    expect(service.togglePolicy).toHaveBeenCalledWith(realm, 'p-1', false);
  });

  it('reorder passes body.priority', async () => {
    await controller.reorder(realm, 'p-1', { priority: 7 });
    expect(service.reorderPolicy).toHaveBeenCalledWith(realm, 'p-1', 7);
  });
});
