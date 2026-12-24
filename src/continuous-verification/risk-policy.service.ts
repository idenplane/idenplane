import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma, type Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CacheService } from '../cache/cache.service.js';
import { ContinuousRiskAssessmentService } from './continuous-risk.service.js';
import {
  conditionError,
  evaluateCondition,
  isPolicySignal,
  POLICY_ACTIONS,
  POLICY_SIGNALS,
  triggeredSignals,
  type PolicyAction,
  type PolicySignal,
  type RiskCondition,
} from './risk-policy-condition.js';

const RISK_POLICY_CACHE_TTL = 60; // seconds

@Injectable()
export class RiskPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly assessment: ContinuousRiskAssessmentService,
  ) {}

  // ─── CRUD ─────────────────────────────────────────────────────────────────

  async createPolicy(realm: Realm, dto: CreateContinuousRiskPolicyDto) {
    validatePolicy(dto, dto?.conditions);
    if (!dto.name?.trim()) throw new BadRequestException('name is required');
    const existing = await this.prisma.continuousRiskPolicy.findFirst({
      where: {
        realmId: realm.id,
        clientId: dto.clientId ?? null,
        name: dto.name,
      },
    });
    if (existing) {
      throw new ConflictException(
        `Continuous risk policy '${dto.name}' already exists in this realm`,
      );
    }

    const policy = await this.prisma.continuousRiskPolicy.create({
      data: {
        realmId: realm.id,
        clientId: dto.clientId ?? null,
        name: dto.name,
        description: dto.description,
        enabled: dto.enabled ?? true,
        priority: dto.priority ?? 0,
        conditions: dto.conditions,
        action: dto.action ?? 'NO_ACTION',
        actionData: dto.actionData === null ? Prisma.DbNull : dto.actionData,
        riskScoreContribution: dto.riskScoreContribution ?? 0,
        cooldownSeconds: dto.cooldownSeconds ?? 300,
      },
    });

    await this.invalidatePolicyCache(realm.id);
    return policy;
  }

  async findAllPolicies(realm: Realm) {
    const policies = await this.prisma.continuousRiskPolicy.findMany({
      where: { realmId: realm.id },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    });
    return policies.map((policy) => ({
      ...policy,
      neverMatches: !!conditionError(policy.conditions),
    }));
  }

  async findPolicyById(realm: Realm, id: string) {
    const policy = await this.prisma.continuousRiskPolicy.findFirst({
      where: { id, realmId: realm.id },
    });
    if (!policy) {
      throw new NotFoundException(`Continuous risk policy '${id}' not found`);
    }
    return policy;
  }

  async updatePolicy(
    realm: Realm,
    id: string,
    dto: UpdateContinuousRiskPolicyDto,
  ) {
    const current = await this.findPolicyById(realm, id);

    validatePolicy(
      dto,
      dto?.conditions === undefined ? current.conditions : dto.conditions,
    );

    // Same rule as createPolicy: names are unique per realm and client. The
    // unique index does not compare NULL client ids, so realm-wide policies
    // rely on this check.
    const name = dto.name ?? current.name;
    const clientId =
      dto.clientId !== undefined ? dto.clientId : current.clientId;
    if (dto.name !== undefined || dto.clientId !== undefined) {
      const clash = await this.prisma.continuousRiskPolicy.findFirst({
        where: {
          realmId: realm.id,
          clientId: clientId ?? null,
          name,
          NOT: { id },
        },
      });
      if (clash) {
        throw new ConflictException(
          `Continuous risk policy '${name}' already exists in this realm`,
        );
      }
    }

    const updated = await this.prisma.continuousRiskPolicy.update({
      where: { id },
      data: {
        name: dto.name,
        description: dto.description,
        enabled: dto.enabled,
        priority: dto.priority,
        clientId: dto.clientId,
        conditions: dto.conditions,
        action: dto.action,
        actionData: dto.actionData === null ? Prisma.DbNull : dto.actionData,
        riskScoreContribution: dto.riskScoreContribution,
        cooldownSeconds: dto.cooldownSeconds,
      },
    });

    await this.invalidatePolicyCache(realm.id);
    return updated;
  }

  async testPolicy(realm: Realm, dto: TestRiskPolicyDto) {
    if (
      !dto ||
      (dto.policyId === undefined) === (dto.conditions === undefined)
    ) {
      throw new BadRequestException('Provide either policyId or conditions');
    }
    if ((dto.sessionId === undefined) === (dto.signals === undefined)) {
      throw new BadRequestException('Provide either sessionId or signals');
    }
    let conditions: unknown;
    let clientId: string | null | undefined;
    if (dto.policyId !== undefined) {
      if (!validId(dto.policyId) || dto.clientId !== undefined) {
        throw new BadRequestException(
          'Provide policyId without a clientId override',
        );
      }
      const saved = await this.findPolicyById(realm, dto.policyId);
      conditions = saved.conditions;
      clientId = saved.clientId;
    } else {
      const error = conditionError(dto.conditions);
      if (error) throw new BadRequestException(error);
      if (dto.clientId != null && !validId(dto.clientId)) {
        throw new BadRequestException('clientId must be a non-empty string');
      }
      conditions = dto.conditions;
      clientId = dto.clientId;
    }

    let triggered: Set<string>;
    let inScope = true;
    if (dto.sessionId !== undefined) {
      const { sessionId } = dto;
      if (!validId(sessionId))
        throw new BadRequestException('sessionId is required');
      const session = await this.prisma.session.findFirst({
        where: { id: sessionId, user: { realmId: realm.id } },
        select: { userId: true, clientId: true, ipAddress: true },
      });
      if (!session) throw new NotFoundException('Session not found');
      const profile = await this.prisma.sessionRiskProfile.findFirst({
        where: { realmId: realm.id, sessionId },
        select: { clientId: true },
      });
      inScope =
        clientId == null ||
        clientId === (profile?.clientId ?? session.clientId);
      triggered = triggeredSignals(
        await this.assessment.previewSignals({
          sessionId,
          realmId: realm.id,
          userId: session.userId,
          ipAddress: session.ipAddress,
          timestamp: new Date(),
        }),
      );
    } else {
      const { signals } = dto;
      if (
        !Array.isArray(signals) ||
        signals.length > POLICY_SIGNALS.length ||
        !signals.every(isPolicySignal) ||
        new Set(signals).size !== signals.length
      ) {
        throw new BadRequestException(
          'signals must be a list of distinct supported signal names',
        );
      }
      triggered = new Set(signals);
    }
    const tree = evaluateCondition(conditions, triggered);
    return { matched: inScope && tree?.matched === true, inScope, tree };
  }

  async deletePolicy(realm: Realm, id: string) {
    await this.findPolicyById(realm, id);
    await this.prisma.continuousRiskPolicy.delete({ where: { id } });
    await this.invalidatePolicyCache(realm.id);
  }

  // ─── Cache helpers ────────────────────────────────────────────────────────

  private policyListCacheKey(realmId: string): string {
    return `risk-policies:${realmId}`;
  }

  private async getCachedPolicies(realmId: string) {
    const cacheKey = this.policyListCacheKey(realmId);
    const cached = await this.cache.getCachedRealmConfig<unknown[]>(cacheKey);
    if (cached) return cached;

    const policies = await this.prisma.continuousRiskPolicy.findMany({
      where: { realmId: realmId },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    });

    await this.cache.cacheRealmConfig(
      cacheKey,
      policies,
      RISK_POLICY_CACHE_TTL,
    );

    return policies;
  }

  private async invalidatePolicyCache(realmId: string): Promise<void> {
    const cacheKey = this.policyListCacheKey(realmId);
    await this.cache.invalidateRealmCache(cacheKey);
  }

  // ─── Toggle helpers ───────────────────────────────────────────────────────

  /**
   * Enable or disable a policy by id.  Returns the updated policy.
   */
  async togglePolicy(realm: Realm, id: string, enabled: boolean) {
    const policy = await this.findPolicyById(realm, id);
    if (typeof enabled !== 'boolean')
      throw new BadRequestException('enabled must be a boolean');
    if (enabled) validatePolicy({ enabled }, policy.conditions);

    const updated = await this.prisma.continuousRiskPolicy.update({
      where: { id },
      data: { enabled },
    });

    await this.invalidatePolicyCache(realm.id);
    return updated;
  }

  async reorderPolicy(realm: Realm, id: string, newPriority: number) {
    const policy = await this.findPolicyById(realm, id);
    if (newPriority === undefined)
      throw new BadRequestException('priority is required');
    validatePolicy({ priority: newPriority }, policy.conditions);

    const updated = await this.prisma.continuousRiskPolicy.update({
      where: { id },
      data: { priority: newPriority },
    });

    await this.invalidatePolicyCache(realm.id);
    return updated;
  }
}

// ─── DTO types (kept in-file; a dedicated .dto.ts is optional) ───────────────

export interface CreateContinuousRiskPolicyDto {
  name: string;
  description?: string | null;
  clientId?: string | null;
  enabled?: boolean;
  priority?: number;
  conditions: RiskCondition;
  action?: PolicyAction;
  actionData?: Prisma.InputJsonObject | null;
  riskScoreContribution?: number;
  cooldownSeconds?: number;
}

export type UpdateContinuousRiskPolicyDto =
  Partial<CreateContinuousRiskPolicyDto>;

export interface TestRiskPolicyDto {
  policyId?: string;
  conditions?: RiskCondition;
  clientId?: string | null;
  sessionId?: string;
  signals?: PolicySignal[];
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validatePolicy(
  dto: UpdateContinuousRiskPolicyDto,
  conditions: unknown,
) {
  const error = conditionError(conditions);
  if (error) throw new BadRequestException(error);
  if (!dto || typeof dto !== 'object' || Array.isArray(dto)) {
    throw new BadRequestException('Invalid policy');
  }
  if (dto.name !== undefined && !validId(dto.name)) {
    throw new BadRequestException('name must be a non-empty string');
  }
  if (dto.clientId != null && !validId(dto.clientId)) {
    throw new BadRequestException('clientId must be a non-empty string');
  }
  if (dto.description != null && typeof dto.description !== 'string') {
    throw new BadRequestException('description must be a string');
  }
  if (
    dto.actionData != null &&
    (typeof dto.actionData !== 'object' || Array.isArray(dto.actionData))
  ) {
    throw new BadRequestException('actionData must be an object');
  }
  if (dto.action !== undefined && !POLICY_ACTIONS.includes(dto.action)) {
    throw new BadRequestException(
      'action must be a supported risk policy action',
    );
  }
  if (dto.enabled !== undefined && typeof dto.enabled !== 'boolean') {
    throw new BadRequestException('enabled must be a boolean');
  }
  for (const [key, min, max] of [
    ['priority', -2147483648, 2147483647],
    ['riskScoreContribution', 0, 100],
    ['cooldownSeconds', 0, 2147483647],
  ] as const) {
    const value = dto[key];
    if (
      value !== undefined &&
      (!Number.isInteger(value) || value < min || value > max)
    ) {
      throw new BadRequestException(
        `${key} must be an integer between ${min} and ${max}`,
      );
    }
  }
}
