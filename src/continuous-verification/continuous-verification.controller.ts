import { isIP } from 'node:net';
import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiBody,
} from '@nestjs/swagger';
import { PrismaService } from '../prisma/prisma.service.js';
import { ContinuousRiskAssessmentService } from './continuous-risk.service.js';
import { DevicePostureService } from './device-posture.service.js';
import {
  NetworkContextService,
  type ReportedNetworkContext,
} from './network-context.service.js';
import { BehavioralBiometricsService } from './behavioral-biometrics.service.js';
import {
  ApiOptionalPagination,
  ApiPagination,
  OptionalPagination,
  Pagination,
  type PageRequest,
  type PaginationOptions,
} from '../common/dto/pagination.dto.js';

/** Risk lists: 50 by default, up to 200. */
const RISK_LIST_PAGE: PaginationOptions = { defaultMax: 50, maxCap: 200 };

@ApiTags('Continuous Verification')
@ApiBearerAuth()
@Controller('admin/realms/:realmName/continuous-verification')
export class ContinuousVerificationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly riskAssessment: ContinuousRiskAssessmentService,
    private readonly devicePosture: DevicePostureService,
    private readonly networkContext: NetworkContextService,
    private readonly behavioralBiometrics: BehavioralBiometricsService,
  ) {}

  // ── Risk Events ───────────────────────────────────────────────────────────

  @Get('events')
  @ApiOperation({ summary: 'List recent continuous risk events for a realm' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of continuous risk events',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'sessionId', required: false })
  @ApiQuery({
    name: 'action',
    required: false,
    enum: ['NO_ACTION', 'NOTIFY', 'STEP_UP_REQUIRED', 'TERMINATE_SESSION'],
  })
  @ApiQuery({
    name: 'riskLevel',
    required: false,
    enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
  })
  @ApiPagination(RISK_LIST_PAGE)
  @ApiResponse({ status: 400, description: 'Invalid first or max' })
  async listRiskEvents(
    @Param('realmName') realmName: string,
    @Query('userId') userId?: string,
    @Query('sessionId') sessionId?: string,
    @Query('action') action?: string,
    @Query('riskLevel') riskLevel?: string,
    @Pagination(RISK_LIST_PAGE) page: PageRequest = { first: 0, max: 50 },
  ) {
    const { first, max } = page;
    const realm = await this.requireRealm(realmName);

    const where: Record<string, unknown> = { realmId: realm.id };
    if (userId) where['userId'] = userId;
    if (sessionId) where['sessionId'] = sessionId;
    if (action) where['action'] = action;
    if (riskLevel) where['riskLevelAfter'] = riskLevel;

    const [items, total] = await Promise.all([
      this.prisma.continuousRiskEvent.findMany({
        where,
        orderBy: { evaluatedAt: 'desc' },
        skip: first,
        take: max,
      }),
      this.prisma.continuousRiskEvent.count({ where }),
    ]);

    return { items, total, first, max };
  }

  // ── Dashboard ─────────────────────────────────────────────────────────────

  @Get('dashboard')
  @ApiOperation({
    summary: 'Continuous risk distribution and trends across active sessions',
  })
  @ApiResponse({ status: 200, description: 'Continuous risk dashboard data' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getDashboard(@Param('realmName') realmName: string) {
    const realm = await this.requireRealm(realmName);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // last 30 days

    const [
      allRecentEvents,
      stepUpEvents,
      terminateEvents,
      activeProfiles,
      profilesByLevel,
    ] = await Promise.all([
      this.prisma.continuousRiskEvent.findMany({
        where: { realmId: realm.id, evaluatedAt: { gte: since } },
        select: {
          riskScoreAfter: true,
          riskLevelAfter: true,
          action: true,
          trustScoreAfter: true,
          evaluatedAt: true,
        },
        orderBy: { evaluatedAt: 'asc' },
      }),
      this.prisma.continuousRiskEvent.count({
        where: {
          realmId: realm.id,
          action: 'STEP_UP_REQUIRED',
          evaluatedAt: { gte: since },
        },
      }),
      this.prisma.continuousRiskEvent.count({
        where: {
          realmId: realm.id,
          action: 'TERMINATE_SESSION',
          evaluatedAt: { gte: since },
        },
      }),
      this.prisma.sessionRiskProfile.count({
        where: { realmId: realm.id },
      }),
      this.prisma.sessionRiskProfile.groupBy({
        by: ['riskLevel'],
        where: { realmId: realm.id },
        _count: { id: true },
      }),
    ]);

    // Score distribution buckets
    const distribution = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
    for (const profile of profilesByLevel) {
      const level = profile.riskLevel as keyof typeof distribution;
      if (level in distribution) {
        distribution[level] = profile._count.id;
      }
    }

    // Daily trend (last 30 days)
    const dailyMap = new Map<
      string,
      { total: number; stepUp: number; terminate: number }
    >();
    for (const e of allRecentEvents) {
      const day = e.evaluatedAt.toISOString().slice(0, 10);
      const entry = dailyMap.get(day) ?? { total: 0, stepUp: 0, terminate: 0 };
      entry.total++;
      if (e.action === 'STEP_UP_REQUIRED') entry.stepUp++;
      if (e.action === 'TERMINATE_SESSION') entry.terminate++;
      dailyMap.set(day, entry);
    }

    const trend = [...dailyMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, counts]) => ({ date, ...counts }));

    const avgRiskScore =
      allRecentEvents.length > 0
        ? Math.round(
            allRecentEvents.reduce((a, r) => a + r.riskScoreAfter, 0) /
              allRecentEvents.length,
          )
        : 0;

    const avgTrustScore =
      allRecentEvents.length > 0
        ? Math.round(
            allRecentEvents.reduce((a, r) => a + r.trustScoreAfter, 0) /
              allRecentEvents.length,
          )
        : 100;

    return {
      period: { from: since, to: new Date() },
      activeSessions: activeProfiles,
      totalEvaluations: allRecentEvents.length,
      stepUpTriggered: stepUpEvents,
      sessionsTerminated: terminateEvents,
      avgRiskScore,
      avgTrustScore,
      distribution,
      trend,
    };
  }

  // ── Single Risk Event ─────────────────────────────────────────────────────

  @Get('events/:id')
  @ApiOperation({
    summary: 'Get a single continuous risk event with signal breakdown',
  })
  @ApiResponse({ status: 200, description: 'Risk event details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getRiskEvent(
    @Param('realmName') realmName: string,
    @Param('id') id: string,
  ) {
    const realm = await this.requireRealm(realmName);

    const event = await this.prisma.continuousRiskEvent.findFirst({
      where: { id, realmId: realm.id },
    });

    if (!event) {
      throw new NotFoundException(`Continuous risk event '${id}' not found`);
    }

    return event;
  }

  // ── Session Risk Profiles ─────────────────────────────────────────────────

  @Get('session-profiles')
  @ApiOperation({ summary: 'List session risk profiles for a realm' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of session risk profiles',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({
    name: 'riskLevel',
    required: false,
    enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
  })
  @ApiQuery({ name: 'stepUpRequired', required: false })
  @ApiPagination(RISK_LIST_PAGE)
  @ApiResponse({ status: 400, description: 'Invalid first or max' })
  async listSessionProfiles(
    @Param('realmName') realmName: string,
    @Query('userId') userId?: string,
    @Query('riskLevel') riskLevel?: string,
    @Query('stepUpRequired') stepUpRequired?: string,
    @Pagination(RISK_LIST_PAGE) page: PageRequest = { first: 0, max: 50 },
  ) {
    const { first, max } = page;
    const realm = await this.requireRealm(realmName);

    const where: Record<string, unknown> = { realmId: realm.id };
    if (userId) where['userId'] = userId;
    if (riskLevel) where['riskLevel'] = riskLevel;
    if (stepUpRequired !== undefined) {
      where['stepUpRequired'] = stepUpRequired === 'true';
    }

    const [items, total] = await Promise.all([
      this.prisma.sessionRiskProfile.findMany({
        where,
        orderBy: { riskScore: 'desc' },
        skip: first,
        take: max,
      }),
      this.prisma.sessionRiskProfile.count({ where }),
    ]);

    return { items, total, first, max };
  }

  @Get('session-profiles/:sessionId')
  @ApiOperation({
    summary: 'Get session risk profile with full signal details',
  })
  @ApiResponse({ status: 200, description: 'Session risk profile details' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getSessionProfile(
    @Param('realmName') realmName: string,
    @Param('sessionId') sessionId: string,
  ) {
    const realm = await this.requireRealm(realmName);

    const profile = await this.prisma.sessionRiskProfile.findFirst({
      where: { sessionId, realmId: realm.id },
    });

    if (!profile) {
      throw new NotFoundException(
        `Session risk profile for session '${sessionId}' not found`,
      );
    }

    // Fetch recent events for this session
    const recentEvents = await this.prisma.continuousRiskEvent.findMany({
      where: { sessionId },
      orderBy: { evaluatedAt: 'desc' },
      take: 10,
    });

    return { profile, recentEvents };
  }

  // ── Device Posture ────────────────────────────────────────────────────────

  @Get('device-posture/:sessionId')
  @ApiOptionalPagination()
  @ApiOperation({ summary: 'Get device posture records for a session' })
  @ApiResponse({
    status: 200,
    description: 'Device posture history for session',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getDevicePosture(
    @Param('realmName') realmName: string,
    @Param('sessionId') sessionId: string,
    @OptionalPagination() page?: PageRequest,
  ) {
    const realm = await this.requireRealm(realmName);
    const where = { sessionId, realmId: realm.id };

    const postureRecords = await this.prisma.devicePostureRecord.findMany({
      where,
      orderBy: page
        ? [{ reportedAt: 'desc' }, { id: 'asc' }]
        : { reportedAt: 'desc' },
      ...(page && { skip: page.first }),
      take: page?.max ?? 50,
    });

    if (
      postureRecords.length === 0 &&
      (!page?.first ||
        !(await this.prisma.devicePostureRecord.count({ where })))
    ) {
      throw new NotFoundException(
        `No device posture records for session '${sessionId}'`,
      );
    }

    return postureRecords;
  }

  // ── Network Context ────────────────────────────────────────────────────────

  @Get('network-context/:sessionId')
  @ApiOptionalPagination()
  @ApiOperation({ summary: 'Get network context records for a session' })
  @ApiResponse({
    status: 200,
    description: 'Network context history for session',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getNetworkContext(
    @Param('realmName') realmName: string,
    @Param('sessionId') sessionId: string,
    @OptionalPagination() page?: PageRequest,
  ) {
    const realm = await this.requireRealm(realmName);
    const where = { sessionId, realmId: realm.id };

    const networkRecords = await this.prisma.networkContextRecord.findMany({
      where,
      orderBy: page
        ? [{ capturedAt: 'desc' }, { id: 'asc' }]
        : { capturedAt: 'desc' },
      ...(page && { skip: page.first }),
      take: page?.max ?? 50,
    });

    if (
      networkRecords.length === 0 &&
      (!page?.first ||
        !(await this.prisma.networkContextRecord.count({ where })))
    ) {
      throw new NotFoundException(
        `No network context records for session '${sessionId}'`,
      );
    }

    return networkRecords;
  }

  // ── Behavioral Biometrics ──────────────────────────────────────────────────

  @Get('behavioral/:userId')
  @ApiOperation({
    summary: 'Get behavioral biometrics profile and recent samples for a user',
  })
  @ApiResponse({
    status: 200,
    description: 'Behavioral biometrics data for user',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getBehavioralBiometrics(
    @Param('realmName') realmName: string,
    @Param('userId') userId: string,
  ) {
    const realm = await this.requireRealm(realmName);
    await this.requireUserInRealm(realm.id, userId);

    const profile = await this.prisma.behavioralBiometricProfile.findUnique({
      where: { userId },
    });

    if (!profile) {
      throw new NotFoundException(
        `Behavioral biometrics profile for user '${userId}' not found`,
      );
    }

    const recentSamples = await this.prisma.behavioralSample.findMany({
      where: { userId },
      orderBy: { collectedAt: 'desc' },
      take: 50,
    });

    return { profile, recentSamples };
  }

  // ── User Risk Summary ─────────────────────────────────────────────────────

  @Get('user/:userId/summary')
  @ApiOperation({ summary: 'Get continuous verification summary for a user' })
  @ApiResponse({
    status: 200,
    description: 'User continuous verification summary',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getUserRiskSummary(
    @Param('realmName') realmName: string,
    @Param('userId') userId: string,
  ) {
    const realm = await this.requireRealm(realmName);
    await this.requireUserInRealm(realm.id, userId);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [sessionProfiles, behavioralProfile, recentEvents, biometricSamples] =
      await Promise.all([
        this.prisma.sessionRiskProfile.findMany({
          where: { realmId: realm.id, userId },
        }),
        this.prisma.behavioralBiometricProfile.findUnique({
          where: { userId },
        }),
        this.prisma.continuousRiskEvent.findMany({
          where: { realmId: realm.id, userId, evaluatedAt: { gte: since } },
          select: {
            riskScoreAfter: true,
            riskLevelAfter: true,
            action: true,
            trustScoreAfter: true,
            evaluatedAt: true,
          },
          orderBy: { evaluatedAt: 'desc' },
          take: 100,
        }),
        this.prisma.behavioralSample.findMany({
          where: { userId },
          orderBy: { collectedAt: 'desc' },
          take: 10,
        }),
      ]);

    const avgRiskScore =
      recentEvents.length > 0
        ? Math.round(
            recentEvents.reduce((a, r) => a + r.riskScoreAfter, 0) /
              recentEvents.length,
          )
        : 0;

    const highRiskSessions = sessionProfiles.filter(
      (p) => p.riskLevel === 'HIGH' || p.riskLevel === 'CRITICAL',
    ).length;

    const activeStepUps = sessionProfiles.filter(
      (p) => p.stepUpRequired,
    ).length;

    return {
      userId,
      activeSessions: sessionProfiles.length,
      highRiskSessions,
      activeStepUps,
      avgRiskScore,
      recentEventsCount: recentEvents.length,
      behavioralProfile: behavioralProfile
        ? {
            sampleCount: behavioralProfile.sampleCount,
            modelConfidence: behavioralProfile.modelConfidence,
            anomalyThreshold: behavioralProfile.anomalyThreshold,
          }
        : null,
      recentSamplesCount: biometricSamples.length,
    };
  }

  // ── SDK Client Endpoints ──────────────────────────────────────────────────────

  /**
   * Record device posture data from SDK/client.
   * This endpoint is called by the client SDK to report device security status.
   */
  @Post('device-posture')
  @ApiOperation({ summary: 'Record device posture from SDK client' })
  @ApiResponse({ status: 201, description: 'Device posture recorded' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        realmId: { type: 'string' },
        userId: { type: 'string' },
        deviceFingerprint: { type: 'string' },
        osType: { type: 'string', nullable: true },
        osVersion: { type: 'string', nullable: true },
        osBuild: { type: 'string', nullable: true },
        securityPatchLevel: { type: 'string', nullable: true },
        lastUpdateDate: { type: 'string', nullable: true },
        diskEncrypted: { type: 'boolean', nullable: true },
        encryptionType: { type: 'string', nullable: true },
        antivirusEnabled: { type: 'boolean', nullable: true },
        antivirusName: { type: 'string', nullable: true },
        firewallEnabled: { type: 'boolean', nullable: true },
        screenLockEnabled: { type: 'boolean' },
        lockTimeoutSeconds: { type: 'number', nullable: true },
        managedDevice: { type: 'boolean' },
        mdmEnrollmentId: { type: 'string', nullable: true },
        jailbroken: { type: 'boolean' },
        deviceTrustTier: { type: 'string' },
        complianceStatus: { type: 'string', nullable: true },
        complianceDetails: { type: 'object', nullable: true },
      },
    },
  })
  async recordDevicePosture(
    @Param('realmName') realmName: string,
    @Body()
    body: {
      sessionId: string;
      realmId: string;
      userId: string;
      deviceFingerprint: string;
      osType?: string | null;
      osVersion?: string | null;
      osBuild?: string | null;
      securityPatchLevel?: string | null;
      lastUpdateDate?: string | null;
      diskEncrypted?: boolean | null;
      encryptionType?: string | null;
      antivirusEnabled?: boolean | null;
      antivirusName?: string | null;
      firewallEnabled?: boolean | null;
      screenLockEnabled?: boolean;
      lockTimeoutSeconds?: number | null;
      managedDevice?: boolean;
      mdmEnrollmentId?: string | null;
      jailbroken?: boolean;
      deviceTrustTier?: string;
      complianceStatus?: string | null;
      complianceDetails?: unknown;
    },
  ) {
    const realm = await this.requireRealm(realmName);
    const session = await this.requireSessionInRealm(realm.id, body.sessionId);
    if (body.userId !== undefined && body.userId !== session.userId) {
      throw new BadRequestException('userId does not match the session');
    }

    await this.riskAssessment.recordDevicePosture(
      body.sessionId,
      realm.id,
      session.userId,
      body.deviceFingerprint,
      {
        osType: body.osType,
        osVersion: body.osVersion,
        osBuild: body.osBuild,
        securityPatchLevel: body.securityPatchLevel ?? null,
        lastUpdateDate: body.lastUpdateDate
          ? new Date(body.lastUpdateDate)
          : null,
        diskEncrypted: body.diskEncrypted,
        encryptionType: body.encryptionType,
        antivirusEnabled: body.antivirusEnabled,
        antivirusName: body.antivirusName,
        firewallEnabled: body.firewallEnabled,
        screenLockEnabled: body.screenLockEnabled,
        lockTimeoutSeconds: body.lockTimeoutSeconds,
        managedDevice: body.managedDevice,
        mdmEnrollmentId: body.mdmEnrollmentId,
        jailbroken: body.jailbroken,
        deviceTrustTier: body.deviceTrustTier,
        complianceStatus: body.complianceStatus,
        complianceDetails: body.complianceDetails,
      },
    );

    return {
      success: true,
      recordedAt: new Date().toISOString(),
    };
  }

  /**
   * Record behavioral biometric samples from SDK/client.
   */
  @Post('behavioral/samples')
  @ApiOperation({
    summary: 'Record behavioral biometric samples from SDK client',
  })
  @ApiResponse({ status: 400, description: 'Invalid samples or velocity' })
  @ApiResponse({ status: 404, description: 'Realm or session not found' })
  @ApiResponse({ status: 201, description: 'Samples recorded' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['sessionId', 'samples'],
      properties: {
        sessionId: { type: 'string' },
        samples: {
          type: 'array',
          items: {
            type: 'object',
            required: ['interactionType'],
            properties: {
              interactionType: {
                type: 'string',
                enum: ['typing', 'pointer', 'scroll', 'keystroke'],
              },
              burstLength: {
                type: 'number',
                nullable: true,
                description:
                  'Typing: how long the burst took, in milliseconds. Scroll: the distance scrolled.',
              },
              latency: {
                type: 'number',
                nullable: true,
                description:
                  'Typing: mean time between key presses, in milliseconds (used to estimate the key count when eventCount is missing).',
              },
              velocity: { type: 'number', nullable: true },
              variance: { type: 'number', nullable: true },
              scrollVelocity: {
                type: 'number',
                nullable: true,
                description:
                  'Scroll speed in pixels per second. Takes precedence over velocity for scroll samples.',
              },
              eventCount: {
                type: 'number',
                nullable: true,
                description: 'Typing: the number of key presses in the burst.',
              },
              hasErrors: {
                type: 'boolean',
                description:
                  'Typing: whether the burst had errors. Leave it out if not tracked: an omitted value is not counted as error-free.',
              },
              collectedAt: { type: 'string' },
            },
          },
        },
      },
    },
  })
  async recordBehavioralSamples(
    @Param('realmName') realmName: string,
    @Body()
    body: {
      sessionId: string;
      samples: Array<{
        interactionType: string;
        burstLength?: number | null;
        latency?: number | null;
        velocity?: number | null;
        variance?: number | null;
        scrollVelocity?: number | null;
        eventCount?: number | null;
        hasErrors?: boolean;
        collectedAt?: string;
      }>;
    },
  ) {
    if (!Array.isArray(body?.samples)) {
      throw new BadRequestException('samples must be an array');
    }
    const realm = await this.requireRealm(realmName);

    // The session must be of this realm: its user's baseline is what changes.
    const { userId } = await this.requireSessionInRealm(
      realm.id,
      body.sessionId,
    );

    // Check the whole batch before persisting any part of it.
    for (const [index, sample] of body.samples.entries()) {
      if (
        !sample ||
        !['typing', 'pointer', 'scroll', 'keystroke'].includes(
          sample.interactionType,
        )
      ) {
        throw new BadRequestException(
          `samples[${index}].interactionType is invalid`,
        );
      }
      for (const key of ['velocity', 'scrollVelocity'] as const) {
        if (sample[key] != null && !Number.isFinite(sample[key])) {
          throw new BadRequestException(
            `samples[${index}].${key} must be a number`,
          );
        }
      }
    }
    for (const sample of body.samples) {
      await this.behavioralBiometrics.recordSample({
        sessionId: body.sessionId,
        userId,
        realmId: realm.id,
        interactionType: sample.interactionType as
          'typing' | 'pointer' | 'scroll' | 'keystroke',
        timestamp: sample.collectedAt
          ? new Date(sample.collectedAt)
          : new Date(),
        ...typingFields(sample),
        velocity:
          sample.interactionType === 'scroll'
            ? (sample.scrollVelocity ?? sample.velocity ?? undefined)
            : (sample.velocity ?? undefined),
      });
    }

    return {
      success: true,
      recordedCount: body.samples.length,
      recordedAt: new Date().toISOString(),
    };
  }

  /**
   * Record network context from SDK/client.
   */
  @Post('network-context')
  @ApiOperation({
    summary: 'Record network context from SDK client',
    description:
      'Requires an IP address. Reports fill missing lookup data and can only add risk flags. Supply latitude and longitude together.',
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid IP address or network fields',
  })
  @ApiResponse({ status: 404, description: 'Realm or session not found' })
  @ApiResponse({ status: 201, description: 'Network context recorded' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['sessionId', 'ipAddress'],
      properties: {
        sessionId: { type: 'string' },
        ipAddress: { type: 'string', description: 'IPv4 or IPv6 address' },
        isp: { type: 'string', nullable: true },
        asn: { type: 'string', nullable: true },
        vpnDetected: { type: 'boolean' },
        proxyDetected: { type: 'boolean' },
        torExitNode: { type: 'boolean' },
        datacenter: { type: 'boolean' },
        country: { type: 'string', nullable: true },
        city: { type: 'string', nullable: true },
        latitude: { type: 'number', nullable: true, minimum: -90, maximum: 90 },
        longitude: {
          type: 'number',
          nullable: true,
          minimum: -180,
          maximum: 180,
        },
      },
    },
  })
  async recordNetworkContext(
    @Param('realmName') realmName: string,
    @Body()
    body: ReportedNetworkContext & { sessionId: string; ipAddress: string },
  ) {
    const realm = await this.requireRealm(realmName);
    if (typeof body?.ipAddress !== 'string' || !isIP(body.ipAddress)) {
      throw new BadRequestException(
        'ipAddress must be a valid IPv4 or IPv6 address',
      );
    }
    const { sessionId, ipAddress, ...reported } = body;
    const session = await this.requireSessionInRealm(realm.id, sessionId);
    for (const key of ['isp', 'asn', 'country', 'city'] as const) {
      if (reported[key] != null && typeof reported[key] !== 'string') {
        throw new BadRequestException(`${key} must be a string`);
      }
    }
    for (const key of [
      'vpnDetected',
      'proxyDetected',
      'torExitNode',
      'datacenter',
    ] as const) {
      if (reported[key] !== undefined && typeof reported[key] !== 'boolean') {
        throw new BadRequestException(`${key} must be a boolean`);
      }
    }
    const { latitude, longitude } = reported;
    if (
      (latitude != null || longitude != null) &&
      (latitude == null ||
        longitude == null ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 ||
        Math.abs(longitude) > 180)
    ) {
      throw new BadRequestException(
        'latitude and longitude must be valid coordinates',
      );
    }
    await this.networkContext.captureNetworkContext(
      sessionId,
      realm.id,
      session.userId,
      ipAddress,
      reported,
    );

    return {
      success: true,
      recordedAt: new Date().toISOString(),
    };
  }

  // ── Private ────────────────────────────────────────────────────────────────

  /** 404 unless the user is of this realm: a user id alone could be any realm's. */
  private async requireUserInRealm(realmId: string, userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException(`User '${userId}' not found`);
  }

  /** The session, if it is a session of a user of this realm; 404 otherwise. */
  private async requireSessionInRealm(realmId: string, sessionId: unknown) {
    const session =
      typeof sessionId === 'string' && sessionId.length > 0
        ? await this.prisma.session.findFirst({
            where: { id: sessionId, user: { realmId } },
            select: { userId: true },
          })
        : null;
    if (!session) throw new NotFoundException('Session not found');
    return session;
  }

  private async requireRealm(realmName: string) {
    const realm = await this.prisma.realm.findUnique({
      where: { name: realmName },
      select: { id: true, name: true },
    });
    if (!realm) throw new NotFoundException(`Realm '${realmName}' not found`);
    return realm;
  }
}

/**
 * The typing fields of a sample, in the meaning the SDK documents
 * (BehavioralSampleInput in packages/idenplane-js):
 *
 *   burstLength  how long the burst took, in ms   -> `duration`
 *   eventCount   key presses in the burst          -> `burstLength` (characters)
 *   latency      mean time between key presses, in ms: the key count is
 *                estimated from it when eventCount is missing
 *   hasErrors    errors in the burst               -> `errorCount` 1 or 0;
 *                left unset when the client did not say
 *
 * Other interaction types keep `burstLength` as sent (a scroll distance).
 * The SDK's pointer `variance` is not stored: the server derives pointer
 * variance from the velocities itself. (It used to be written to
 * `acceleration`, a different quantity that nothing read.)
 */
export function typingFields(sample: {
  interactionType: string;
  burstLength?: number | null;
  latency?: number | null;
  eventCount?: number | null;
  hasErrors?: boolean;
}): { burstLength?: number; duration?: number; errorCount?: number } {
  const positive = (v: number | null | undefined): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
  if (
    sample.interactionType !== 'typing' &&
    sample.interactionType !== 'keystroke'
  ) {
    const b = sample.burstLength;
    return typeof b === 'number' && Number.isFinite(b)
      ? { burstLength: b }
      : {};
  }
  // Int columns: cap so a bogus value cannot overflow them
  const durationMs = positive(sample.burstLength);
  const duration =
    durationMs === undefined
      ? undefined
      : Math.min(Math.round(durationMs), 86_400_000);
  const keys = positive(sample.eventCount);
  const latency = positive(sample.latency);
  let chars: number | undefined;
  if (keys !== undefined) chars = Math.round(keys);
  else if (duration !== undefined && latency !== undefined)
    chars = Math.max(1, Math.round(duration / latency));
  if (chars !== undefined) chars = Math.min(chars, 1_000_000);
  const errorCount =
    sample.hasErrors === true ? 1 : sample.hasErrors === false ? 0 : undefined;
  return {
    ...(chars !== undefined ? { burstLength: chars } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(errorCount !== undefined ? { errorCount } : {}),
  };
}
