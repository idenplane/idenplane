import { baseScopeName } from '../scopes/organization-scope.js';
import { splitScopes } from '../scopes/scope-names.js';
import {
  activeDecision,
  activeDeclines,
  categoryScopes,
  consentDecision,
  consentChoices,
  enabledCategories,
  isDeclined,
  latestDecision,
  portalChoices,
  type Choices,
  type GrantMetadata,
} from './consent-preferences.js';
import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma, type UserConsent } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { endUserClientSessions } from '../sessions/delete-sessions.js';
import { BackchannelLogoutService } from '../tokens/backchannel-logout.service.js';

export interface ConsentRequest {
  userId: string;
  clientId: string;
  clientName: string;
  /** Actual validated callback, kept server-side through the form post. */
  mcpRedirectHost?: string;
  realmName: string;
  scopes: string[];
  oauthParams: Record<string, string>;
  /**
   * The ACR level satisfied by the authentication that preceded the consent
   * screen. Carried across the consent round-trip so the issued authorization
   * code reflects the real auth context (RFC 8176 / RFC 9068).
   */
  satisfiedAcr?: string;
  /** The authentication methods performed (e.g. `['pwd', 'otp']`). */
  amr?: string[];
  /** When the end user authenticated, as an ISO string (OIDC `auth_time`). */
  authTime?: string;
}

export type ConsentAction = 'granted' | 'revoked' | 'updated';

export interface ConsentContext {
  ipAddress?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
}

export interface ConsentHistoryEntry {
  id: string;
  userId: string;
  clientId: string;
  action: ConsentAction;
  scopes: string[];
  policyVersion: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

@Injectable()
export class ConsentService {
  private readonly logger = new Logger(ConsentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly backchannelLogout: BackchannelLogoutService,
  ) {}

  // Even a client without requireConsent can have asked with prompt=consent.
  // Dropping that prompt must not silently restore a refused permission.
  async authorizationDeclines(
    realmId: string,
    userId: string,
    clientId: string,
  ) {
    const { entry: _entry, ...rules } = await activeDecision(
      this.prisma,
      realmId,
      userId,
      clientId,
      false,
    );
    if (rules.excluded.size || rules.conflicts.size) return rules;
  }

  /** A missing decision needs a prompt. A recorded decline narrows the grant. */
  async consentedScopes(
    userId: string,
    clientId: string,
    requested: string[],
    realmId: string,
    effective: string[] = requested,
  ): Promise<string[] | null> {
    const consent = await this.prisma.userConsent.findUnique({
      where: { userId_clientId: { userId, clientId } },
      select: { scopes: true, updatedAt: true },
    });
    if (!consent) return null;

    // 1.6.1 compared the explicit request only. A later default assignment
    // participates in category checks but is not a missing requested scope.
    const missing = requested.filter((s) => !consent.scopes.includes(s));
    const categories = await enabledCategories(this.prisma, realmId);
    if (!categories.length) return missing.length ? null : effective;
    const choices = consentChoices(categories, effective);

    const entry = await latestDecision(this.prisma, userId, clientId);
    const metadata = entry?.metadata;
    const versions = metadata?.policyVersions;
    const acceptedAt = metadata?.acceptedAt
      ? new Date(metadata.acceptedAt)
      : consent.updatedAt;
    const decision = activeDeclines(categories, metadata?.declinedCategories);
    for (const c of choices) {
      const decline = metadata?.declinedCategories?.[c.id];
      if (decline) {
        if (
          c.required ||
          decline.policyId !== c.policyId ||
          decline.version !== c.version
        )
          return null;
      } else if (versions) {
        if (!Object.hasOwn(versions, c.id)) {
          // A new category covering a known scope needs a decision. An
          // implicit default alone does not, unless a policy was published.
          if (
            c.scopes.some(
              (s) => consent.scopes.includes(s) || requested.includes(s),
            ) ||
            (c.publishedAt && c.publishedAt > acceptedAt)
          )
            return null;
          continue;
        }
        if (versions[c.id] !== c.version) return null;
        if (
          metadata?.policyIds &&
          Object.hasOwn(metadata.policyIds, c.id) &&
          metadata.policyIds[c.id] !== c.policyId
        )
          return null;
      } else if (
        entry?.policyVersion &&
        metadata?.categoryKeys?.includes(c.key)
      ) {
        if (entry.policyVersion !== c.version) return null;
      } else if (c.publishedAt && c.publishedAt > acceptedAt) return null;
    }

    if (missing.some((s) => !isDeclined(decision, s))) return null;
    return effective.filter((s) => !isDeclined(decision, s));
  }

  async preferences(realmId: string, request: ConsentRequest) {
    const choices = consentChoices(
      await enabledCategories(this.prisma, realmId),
      request.scopes,
      !!request.mcpRedirectHost,
    );
    // Reject a form rendered under different rules, including removed categories.
    const snapshot = choices.length
      ? this.crypto.sha256(JSON.stringify(choices))
      : undefined;
    return { choices, snapshot };
  }

  async approveRequest(
    realmId: string,
    request: ConsentRequest,
    body: Record<string, unknown>,
  ) {
    const { choices, snapshot } = await this.preferences(realmId, request);
    const versioned =
      Object.hasOwn(body, 'policy_snapshot') &&
      !(snapshot === undefined && body['policy_snapshot'] === '');
    if (versioned && body['policy_snapshot'] !== snapshot) return null;
    if (!versioned && Object.hasOwn(body, 'consent_categories')) return null;
    // 1.6.1 themes have only Allow and Deny. Allow covers the whole request.
    const decision = versioned
      ? consentDecision(request.scopes, choices, body['consent_categories'])
      : { scopes: request.scopes, declined: [] };
    if (!decision) return null;
    const { scopes, declined } = decision;
    const accepted = choices.filter((c) => !declined.includes(c));
    const unique = [
      ...new Set(
        accepted.map((c) => c.version).filter((v): v is string => !!v),
      ),
    ];
    const revoke = async (
      db: Prisma.TransactionClient,
      oauthClientId: string,
    ) => {
      const ended = await endUserClientSessions(
        db,
        realmId,
        request.userId,
        oauthClientId,
      );
      return () =>
        this.backchannelLogout.notifySessionsEnded(
          { id: realmId, name: request.realmName },
          ended,
        );
    };
    return {
      approvedScopes: scopes,
      // Do not grant new scopes or accept new policies on the error path.
      recordRefusal: async () => {
        if (!declined.length) return;
        const withdraw = async (db: Prisma.TransactionClient) => {
          const { userId, clientId } = request;
          const grant = await db.userConsent.findUnique({
            where: { userId_clientId: { userId, clientId } },
            include: { client: { select: { clientId: true } } },
          });
          if (grant) {
            const ok = await this.withdrawScopes(db, realmId, grant, declined);
            if (ok === null) return null;
            if (ok) return revoke(db, grant.client.clientId);
            return;
          }
          const { entry } = await activeDecision(db, realmId, userId, clientId);
          const refused = this.refusals(declined);
          const declinedCategories = {
            ...entry?.metadata?.declinedCategories,
            ...refused,
          };
          const metadata = { declinedCategories };
          await db.userConsentHistory.create({
            data: { userId, clientId, action: 'updated', scopes: [], metadata },
          });

          // A client without mandatory consent can already have live tokens.
          const oauthId = request.oauthParams['client_id'];
          if (!oauthId) return;
          const expiresAt = { gt: new Date() };
          const tokens = await db.refreshToken.findMany({
            where: {
              clientId: oauthId,
              revoked: false,
              expiresAt,
              session: { userId, user: { realmId }, expiresAt },
            },
            select: { scope: true },
          });
          if (!tokens.length) return;
          const categories = await enabledCategories(db, realmId);
          const rules = activeDeclines(categories, refused);
          for (const { scope } of tokens) {
            if (splitScopes(scope ?? '').some((s) => isDeclined(rules, s)))
              return revoke(db, oauthId);
          }
        };
        for (let attempt = 0; attempt < 3; attempt++) {
          const afterCommit = await this.prisma.$transaction(withdraw);
          if (afterCommit !== null) return afterCommit?.();
        }
        this.logger.warn('Consent withdrawal conflicted on all three attempts');
      },
      // A successful authorization commits the decision together with its code.
      recordConsent: async (
        db: Prisma.TransactionClient,
        oauthClientId: string,
      ) => {
        const metadata = {
          policyVersions: Object.fromEntries(
            accepted.map((c) => [c.id, c.version]),
          ),
          policyIds: Object.fromEntries(
            accepted.map((c) => [c.id, c.policyId]),
          ),
          declinedCategories: this.refusals(declined),
          ...(request.mcpRedirectHost && {
            redirectHost: request.mcpRedirectHost,
          }),
        };
        const { previousScopes } = await this.writeGrant(
          db,
          realmId,
          request.userId,
          request.clientId,
          scopes,
          {
            policyVersion: unique.length === 1 ? unique[0] : undefined,
            approved: accepted.flatMap((c) =>
              c.scopes.filter((s) => scopes.includes(s)),
            ),
            context: { metadata },
          },
        );
        // Only an explicit withdrawal from the previous grant ends sessions.
        // A smaller request alone, first consent and repeated refusals don't.
        if (
          declined.some((c) => c.scopes.some((s) => previousScopes.includes(s)))
        )
          return revoke(db, oauthClientId);
      },
    };
  }

  private refusals(declined: Choices) {
    return Object.fromEntries(
      declined.map(({ id, version, policyId, scopes }) => [
        id,
        { version, policyId, scopes },
      ]),
    );
  }

  /** Only withdraw existing permissions here. Adding any requires a fresh request. */
  async withdrawCategory(
    realmId: string,
    userId: string,
    clientId: string,
    categoryId: string,
    context: ConsentContext,
  ) {
    return this.prisma.$transaction(async (db) => {
      const consent = await db.userConsent.findFirst({
        where: { userId, clientId, client: { realmId } },
      });
      if (!consent) return false;
      const categories = await enabledCategories(db, realmId);
      const choices = consentChoices(categories, consent.scopes);
      if (
        !portalChoices(choices).some((c) => c.id === categoryId && c.removable)
      )
        return false;
      const category = choices.find((c) => c.id === categoryId)!;
      const changed = await this.withdrawScopes(
        db,
        realmId,
        consent,
        [category],
        {
          ...context,
          metadata: {
            source: 'account_console',
            withdrawnCategory: categoryId,
          },
        },
      );
      return changed ? category.name : false;
    });
  }

  private async withdrawScopes(
    db: Prisma.TransactionClient,
    realmId: string,
    consent: UserConsent,
    declined: Choices,
    context: ConsentContext = {},
  ) {
    const remove = new Set(declined.flatMap((c) => c.scopes));
    const scopes = consent.scopes.filter((s) => !remove.has(s));
    if (scopes.length === consent.scopes.length) return false;
    const { count } = await db.userConsent.updateMany({
      where: { id: consent.id, updatedAt: consent.updatedAt },
      data: { scopes },
    });
    if (!count) return null;
    const { userId, clientId } = consent;
    const { entry } = await activeDecision(db, realmId, userId, clientId);
    const previous = entry?.metadata;
    const policyVersions = { ...previous?.policyVersions };
    const policyIds = { ...previous?.policyIds };
    for (const { id } of declined) {
      delete policyVersions[id];
      delete policyIds[id];
    }
    await this.recordConsentHistory(
      realmId,
      userId,
      clientId,
      'updated',
      scopes,
      entry?.policyVersion ?? undefined,
      {
        ...context,
        metadata: {
          ...context.metadata,
          acceptedAt: previous?.acceptedAt ?? consent.updatedAt.toISOString(),
          // A 1.6.1 grant has no snapshot. An empty snapshot means no
          // previously accepted categories remain on a versioned grant.
          ...(previous?.policyVersions && { policyVersions }),
          ...(previous?.policyIds && { policyIds }),
          declinedCategories: {
            ...previous?.declinedCategories,
            ...this.refusals(declined),
          },
        },
      },
      db,
    );
    return true;
  }

  /**
   * Store a pending consent request in DB. Returns a token for retrieval.
   */
  async storeConsentRequest(data: ConsentRequest): Promise<string> {
    const token = this.crypto.generateSecret(16);
    const tokenHash = this.crypto.sha256(token);

    await this.prisma.pendingAction.create({
      data: {
        tokenHash,
        type: 'consent_request',
        data: data as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 min TTL
      },
    });

    return token;
  }

  /** Read a live request while rendering the consent form. */
  async getConsentRequest(
    token: string,
    realmName: string,
    userId: string,
    consume = false,
  ): Promise<ConsentRequest | undefined> {
    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
    });
    if (
      !action ||
      action.type !== 'consent_request' ||
      action.expiresAt <= new Date()
    ) {
      return undefined;
    }
    const data = action.data as unknown as ConsentRequest;
    if (data.realmName !== realmName || data.userId !== userId)
      return undefined;

    if (consume) {
      const { count } = await this.prisma.pendingAction.deleteMany({
        where: {
          id: action.id,
          type: 'consent_request',
          expiresAt: { gt: new Date() },
        },
      });
      if (count !== 1) return undefined;
    }
    return data;
  }

  @Interval(120_000)
  async cleanupExpiredConsentRequests(): Promise<void> {
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: { type: 'consent_request', expiresAt: { lt: new Date() } },
    });
    if (count > 0) {
      this.logger.debug(`Cleaned up ${count} expired consent requests`);
    }
  }

  /**
   * Resolve which consent categories a set of granted scopes belongs to, in a
   * realm. A category governs a scope when the scope is in its configured
   * `scopes`, or — when `scopes` is empty (unconfigured) — when the category
   * `key` equals one of the scopes (the convention default). Setting any
   * explicit scope on a category therefore overrides the key fallback for it.
   *
   * The returned keys are what per-category statistics group by
   * (`UserConsentHistory.metadata.categoryKeys`).
   */
  async resolveCategoryKeys(
    realmId: string,
    scopes: string[],
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<string[]> {
    if (scopes.length === 0) return [];
    const names = new Set(scopes.map(baseScopeName));
    const categories = await db.consentCategory.findMany({
      where: { realmId, enabled: true },
      select: { key: true, scopes: true },
      orderBy: { key: 'asc' },
    });
    return categories
      .filter((c) => categoryScopes(c).some((s) => names.has(s)))
      .map((c) => c.key);
  }

  /**
   * Record a consent action in the history table.
   *
   * The granted scopes are resolved to their consent categories and stored as
   * `metadata.categoryKeys` so per-category statistics populate from real
   * grants. Runs for every action (grant/update/revoke) since both write paths
   * funnel through here.
   */
  private async recordConsentHistory(
    realmId: string,
    userId: string,
    clientId: string,
    action: ConsentAction,
    scopes: string[],
    policyVersion?: string,
    context?: ConsentContext,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const categoryKeys = await this.resolveCategoryKeys(realmId, scopes, db);
    const baseMeta = context?.metadata;
    const metadata =
      categoryKeys.length > 0
        ? { ...(baseMeta ?? {}), categoryKeys }
        : baseMeta;

    await db.userConsentHistory.create({
      data: {
        userId,
        clientId,
        action,
        scopes,
        policyVersion: policyVersion ?? null,
        ipAddress: context?.ipAddress ?? null,
        userAgent: context?.userAgent ?? null,
        metadata: metadata
          ? (metadata as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      },
    });
  }

  /**
   * Grant consent with history tracking and versioning support.
   */
  async grantConsent(
    realmId: string,
    userId: string,
    clientId: string,
    scopes: string[],
    policyVersion?: string,
    context?: ConsentContext,
  ) {
    const { grant } = await this.prisma.$transaction((db) =>
      this.writeGrant(db, realmId, userId, clientId, scopes, {
        policyVersion,
        context,
      }),
    );
    return grant;
  }

  /** The caller commits the grant together with its authorization or device code. */
  async writeGrant(
    db: Prisma.TransactionClient,
    realmId: string,
    userId: string,
    clientId: string,
    scopes: string[],
    options: {
      policyVersion?: string;
      context?: ConsentContext;
      previous?: Awaited<ReturnType<typeof activeDecision>>;
      approved?: string[];
    },
  ) {
    let { policyVersion, context } = options;
    const existing = await db.userConsent.findUnique({
      where: { userId_clientId: { userId, clientId } },
      select: { scopes: true, updatedAt: true },
    });

    // A request for unrelated scopes must not erase an earlier refusal.
    const metadata = context?.metadata as GrantMetadata | undefined;
    if (metadata?.declinedCategories || !metadata?.policyVersions) {
      const { entry: last, excluded } =
        options.previous ??
        (await activeDecision(
          db,
          realmId,
          userId,
          clientId,
          true,
          options.approved,
        ));
      const previous = last?.metadata;
      if (metadata?.declinedCategories) {
        for (const [id, decision] of Object.entries(
          previous?.declinedCategories ?? {},
        )) {
          if (
            !Object.hasOwn(metadata.policyVersions ?? {}, id) &&
            !Object.hasOwn(metadata.declinedCategories, id)
          )
            metadata.declinedCategories[id] = decision;
        }
      } else if (existing || previous?.declinedCategories) {
        // Device approval isn't acceptance of a policy. Retain the original
        // date even for a 1.6.1 grant with no history or version snapshot.
        // Keep 1.6.1 scope replacement unless preserving a partial grant.
        if (existing && excluded.size)
          scopes = [...new Set([...existing.scopes, ...scopes])];
        policyVersion ??= last?.policyVersion ?? undefined;
        context = {
          ...context,
          metadata: {
            ...context?.metadata,
            ...(previous?.policyVersions && {
              policyVersions: previous.policyVersions,
            }),
            ...(previous?.policyIds && { policyIds: previous.policyIds }),
            ...(previous?.declinedCategories && {
              declinedCategories: previous.declinedCategories,
            }),
            acceptedAt:
              previous?.acceptedAt ?? existing?.updatedAt.toISOString(),
          },
        };
      }
    }

    const action = existing ? 'updated' : 'granted';

    const grant = await db.userConsent.upsert({
      where: { userId_clientId: { userId, clientId } },
      create: { userId, clientId, scopes },
      update: { scopes },
    });

    await this.recordConsentHistory(
      realmId,
      userId,
      clientId,
      action,
      scopes,
      policyVersion,
      context,
      db,
    );

    return { grant, previousScopes: existing?.scopes ?? [] };
  }

  /**
   * Revoke consent for a user-client pair with history tracking.
   */
  async revokeConsent(
    realmId: string,
    userId: string,
    clientId: string,
    context?: ConsentContext,
  ) {
    await this.prisma.$transaction(async (db) => {
      const existing = await db.userConsent.findUnique({
        where: { userId_clientId: { userId, clientId } },
      });

      await db.userConsent.deleteMany({
        where: { userId, clientId },
      });

      const last = existing ? null : await latestDecision(db, userId, clientId);
      if (existing || last?.metadata?.declinedCategories) {
        await this.recordConsentHistory(
          realmId,
          userId,
          clientId,
          'revoked',
          existing?.scopes ?? [],
          undefined,
          context,
          db,
        );
      }
    });
  }

  /**
   * Get consent history for a user-client pair.
   */
  async getConsentHistory(
    userId: string,
    clientId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<ConsentHistoryEntry[]> {
    return this.prisma.userConsentHistory.findMany({
      where: { userId, clientId },
      orderBy: { createdAt: 'desc' },
      skip: options?.offset ?? 0,
      take: options?.limit ?? 50,
    }) as Promise<ConsentHistoryEntry[]>;
  }
}
