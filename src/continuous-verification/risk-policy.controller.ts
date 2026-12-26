import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UseGuards,
  Patch,
  Req,
  ForbiddenException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBody,
  ApiExtraModels,
  ApiSchema,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
  ApiOperation,
  ApiSecurity,
  ApiResponse,
} from '@nestjs/swagger';
import type { AdminPrincipal } from '../admin-rbac/admin-access-policy.js';
import { holdsPermission } from '../admin-rbac/admin-permissions.js';
import type { Realm } from '@prisma/client';
import { RiskPolicyService } from './risk-policy.service.js';
import type {
  CreateContinuousRiskPolicyDto,
  UpdateContinuousRiskPolicyDto,
  TestRiskPolicyDto,
} from './risk-policy.service.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { PaginateList } from '../common/dto/pagination.dto.js';
import {
  MAX_CONDITION_DEPTH,
  MAX_CONDITION_NODES,
  POLICY_ACTIONS,
  POLICY_SIGNALS,
} from './risk-policy-condition.js';

@ApiSchema({
  minProperties: 1,
  maxProperties: 1,
  additionalProperties: false,
  description: `Exactly one operator. Up to ${MAX_CONDITION_DEPTH} levels and ${MAX_CONDITION_NODES} nodes including the root.`,
})
class ContinuousRiskCondition {
  @ApiPropertyOptional({ enum: [...POLICY_SIGNALS] })
  signal?: string;

  @ApiPropertyOptional({ type: () => [ContinuousRiskCondition], minItems: 1 })
  all?: ContinuousRiskCondition[];

  @ApiPropertyOptional({ type: () => [ContinuousRiskCondition], minItems: 1 })
  any?: ContinuousRiskCondition[];
}

class RiskConditionResult {
  @ApiProperty()
  matched: boolean;

  @ApiPropertyOptional({ enum: [...POLICY_SIGNALS] })
  signal?: string;

  @ApiPropertyOptional({ enum: ['all', 'any'] })
  operator?: string;

  @ApiPropertyOptional({ type: () => [RiskConditionResult] })
  children?: RiskConditionResult[];
}

const condition = { $ref: getSchemaPath(ContinuousRiskCondition) };
const policyProperties = {
  name: { type: 'string', minLength: 1 },
  description: { type: 'string', nullable: true },
  clientId: { type: 'string', minLength: 1, nullable: true },
  enabled: { type: 'boolean' },
  priority: { type: 'integer', minimum: -2147483648, maximum: 2147483647 },
  conditions: condition,
  action: {
    type: 'string',
    enum: [...POLICY_ACTIONS],
    description:
      'NO_ACTION adds points only. NOTIFY marks the risk event as an alert without sending a message. STEP_UP requires MFA or WebAuthn for the user. TERMINATE queues session revocation. The strongest policy or threshold wins.',
  },
  actionData: {
    type: 'object',
    nullable: true,
    description: 'Stored for compatibility. Has no effect on evaluation.',
  },
  riskScoreContribution: { type: 'integer', minimum: 0, maximum: 100 },
  cooldownSeconds: {
    type: 'integer',
    minimum: 0,
    maximum: 2147483647,
    description:
      'Minimum time since the previous session assessment. Defaults to 300 seconds. Zero checks every assessment.',
  },
};

@ApiExtraModels(ContinuousRiskCondition, RiskConditionResult)
@ApiTags('Continuous Verification (Risk Policies)')
@Controller('admin/realms/:realmName/risk-policies')
@UseGuards(RealmGuard)
@ApiSecurity('admin-api-key')
export class RiskPolicyController {
  constructor(private readonly riskPolicyService: RiskPolicyService) {}

  // ─── CRUD ─────────────────────────────────────────────────────────────────

  @Post()
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'conditions'],
      properties: policyProperties,
    },
  })
  @ApiOperation({ summary: 'Create a continuous risk policy in a realm' })
  @ApiResponse({ status: 201, description: 'Policy created' })
  @ApiResponse({
    status: 400,
    description: 'Invalid policy. Condition errors include the field path.',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({
    status: 409,
    description: 'Conflict — policy with same name already exists',
  })
  create(
    @CurrentRealm() realm: Realm,
    @Body() dto: CreateContinuousRiskPolicyDto,
  ) {
    return this.riskPolicyService.createPolicy(realm, dto);
  }

  @Get()
  @PaginateList()
  @ApiOperation({ summary: 'List all continuous risk policies in a realm' })
  @ApiResponse({
    status: 200,
    description:
      'Array of continuous risk policies. Invalid stored conditions never match until repaired.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'conditions', 'neverMatches'],
        properties: {
          ...policyProperties,
          id: { type: 'string' },
          realmId: { type: 'string' },
          conditions: {
            description:
              'ContinuousRiskCondition, or the original invalid JSON when neverMatches is true.',
          },
          neverMatches: { type: 'boolean' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  findAll(@CurrentRealm() realm: Realm) {
    return this.riskPolicyService.findAllPolicies(realm);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Test saved or draft risk policy conditions without enforcement',
    description:
      'Choose policyId or draft conditions with optional clientId, and sessionId or triggered signals. Uses current stored telemetry only. Ignores enabled state and cooldown. No profile, event or network capture is written.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        policyId: { type: 'string', minLength: 1 },
        conditions: condition,
        clientId: policyProperties.clientId,
        sessionId: { type: 'string', minLength: 1 },
        signals: {
          type: 'array',
          uniqueItems: true,
          maxItems: POLICY_SIGNALS.length,
          items: { type: 'string', enum: [...POLICY_SIGNALS] },
        },
      },
      allOf: [
        {
          oneOf: [{ required: ['policyId'] }, { required: ['conditions'] }],
        },
        { not: { required: ['policyId', 'clientId'] } },
        { oneOf: [{ required: ['signals'] }, { required: ['sessionId'] }] },
      ],
    },
  })
  @ApiResponse({
    status: 200,
    description:
      'Match including client scope. A null tree denotes an invalid stored condition.',
    schema: {
      type: 'object',
      required: ['matched', 'inScope', 'tree'],
      properties: {
        matched: { type: 'boolean' },
        inScope: { type: 'boolean' },
        tree: {
          nullable: true,
          allOf: [{ $ref: getSchemaPath(RiskConditionResult) }],
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid policy or test input' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description: 'Session tests also require sessions:read',
  })
  @ApiResponse({
    status: 404,
    description: 'Policy or session not found in this realm',
  })
  test(
    @CurrentRealm() realm: Realm,
    @Body() dto: TestRiskPolicyDto,
    @Req() request: { adminPrincipal: AdminPrincipal },
  ) {
    const key = request.adminPrincipal.apiKey;
    if (
      dto?.sessionId !== undefined &&
      key &&
      !holdsPermission(key.permissions, 'sessions', 'read')
    ) {
      throw new ForbiddenException('Session tests require sessions:read');
    }
    return this.riskPolicyService.testPolicy(realm, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single continuous risk policy by ID' })
  @ApiResponse({ status: 200, description: 'Continuous risk policy details' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  findOne(@CurrentRealm() realm: Realm, @Param('id') id: string) {
    return this.riskPolicyService.findPolicyById(realm, id);
  }

  @Put(':id')
  @ApiBody({ schema: { type: 'object', properties: policyProperties } })
  @ApiOperation({ summary: 'Update a continuous risk policy' })
  @ApiResponse({ status: 200, description: 'Policy updated' })
  @ApiResponse({
    status: 400,
    description:
      'Invalid policy. The resulting conditions must be valid, including when omitted. Errors include the field path.',
  })
  @ApiResponse({
    status: 409,
    description: 'Policy name already in use for this client',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  update(
    @CurrentRealm() realm: Realm,
    @Param('id') id: string,
    @Body() dto: UpdateContinuousRiskPolicyDto,
  ) {
    return this.riskPolicyService.updatePolicy(realm, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a continuous risk policy' })
  @ApiResponse({ status: 204, description: 'Policy deleted' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  remove(@CurrentRealm() realm: Realm, @Param('id') id: string) {
    return this.riskPolicyService.deletePolicy(realm, id);
  }

  // ─── Toggle & Reorder ───────────────────────────────────────────────────

  @Patch(':id/toggle')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['enabled'],
      properties: { enabled: policyProperties.enabled },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid enabled state or conditions',
  })
  @ApiOperation({
    summary: 'Enable or disable a continuous risk policy',
    description:
      'A policy with invalid conditions can be disabled but cannot be enabled until repaired.',
  })
  @ApiResponse({
    status: 200,
    description: 'Policy updated with new enabled state',
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  toggle(
    @CurrentRealm() realm: Realm,
    @Param('id') id: string,
    @Body() body: { enabled: boolean },
  ) {
    return this.riskPolicyService.togglePolicy(realm, id, body?.enabled);
  }

  @Patch(':id/priority')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['priority'],
      properties: { priority: policyProperties.priority },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid priority or conditions' })
  @ApiOperation({
    summary: 'Reorder a continuous risk policy by changing its priority',
    description: 'Updates the priority value of the specified policy.',
  })
  @ApiResponse({ status: 200, description: 'Policy updated with new priority' })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized — missing or invalid admin API key',
  })
  @ApiResponse({ status: 404, description: 'Policy not found' })
  reorder(
    @CurrentRealm() realm: Realm,
    @Param('id') id: string,
    @Body() body: { priority: number },
  ) {
    return this.riskPolicyService.reorderPolicy(realm, id, body?.priority);
  }
}
