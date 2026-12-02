import { Injectable, NotFoundException } from '@nestjs/common';
import type { ClientInitialAccessToken, Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';

/** Default lifetime of an initial access token: a day. */
export const DEFAULT_INITIAL_ACCESS_TOKEN_SECONDS = 86_400;
/** Longest lifetime: 30 days. */
export const MAX_INITIAL_ACCESS_TOKEN_SECONDS = 30 * 86_400;
/** Most registrations one token may be good for. */
export const MAX_INITIAL_ACCESS_TOKEN_USES = 1000;

/** An initial access token as the admin API shows it (never the token). */
export interface InitialAccessTokenView {
  id: string;
  /** Keycloak's fields: creation time and lifetime in seconds. */
  timestamp: number;
  expiration: number;
  count: number;
  remainingCount: number;
  expiresAt: string;
  createdAt: string;
  createdBy: string | null;
  expired: boolean;
}

function view(row: ClientInitialAccessToken, now = Date.now()) {
  return {
    id: row.id,
    timestamp: Math.floor(row.createdAt.getTime() / 1000),
    expiration: Math.round(
      (row.expiresAt.getTime() - row.createdAt.getTime()) / 1000,
    ),
    count: row.maxUses,
    remainingCount: Math.max(0, row.maxUses - row.uses),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    expired: row.expiresAt.getTime() <= now,
  } satisfies InitialAccessTokenView;
}

/**
 * Initial access tokens for dynamic client registration (RFC 7591 §3): an
 * admin creates one for a number of registrations (`count`) within a time
 * (`expiration` seconds), and hands it to whoever registers the clients.
 * Only its SHA-256 is stored; the token is in the create response only.
 */
@Injectable()
export class InitialAccessTokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async create(
    realm: Realm,
    input: { expiration?: number; count?: number },
    createdBy: string | null,
  ): Promise<InitialAccessTokenView & { token: string }> {
    const seconds = input.expiration ?? DEFAULT_INITIAL_ACCESS_TOKEN_SECONDS;
    const token = this.crypto.generateSecret();
    const now = new Date();
    const row = await this.prisma.clientInitialAccessToken.create({
      data: {
        realmId: realm.id,
        tokenHash: this.crypto.sha256(token),
        createdAt: now,
        expiresAt: new Date(now.getTime() + seconds * 1000),
        maxUses: input.count ?? 1,
        createdBy,
      },
    });
    return { ...view(row), token };
  }

  async list(realm: Realm): Promise<InitialAccessTokenView[]> {
    const rows = await this.prisma.clientInitialAccessToken.findMany({
      where: { realmId: realm.id },
      orderBy: { createdAt: 'desc' },
    });
    const now = Date.now();
    return rows.map((r) => view(r, now));
  }

  async remove(realm: Realm, id: string): Promise<void> {
    const { count } = await this.prisma.clientInitialAccessToken.deleteMany({
      where: { id, realmId: realm.id },
    });
    if (count === 0) {
      throw new NotFoundException(`Initial access token '${id}' not found`);
    }
  }

  /**
   * The id of the realm's initial access token `token`, if it is unexpired
   * and not used up; null otherwise. Does not count a use.
   */
  async check(realm: Realm, token: string): Promise<string | null> {
    const row = await this.prisma.clientInitialAccessToken.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
    });
    if (
      !row ||
      row.realmId !== realm.id ||
      row.expiresAt.getTime() <= Date.now() ||
      row.uses >= row.maxUses
    ) {
      return null;
    }
    return row.id;
  }

  /**
   * Counts one registration against the token, if it is still unexpired and
   * not used up: one conditional update, so concurrent registrations never
   * use it more than `count` times. False when it was not counted.
   */
  async consume(id: string): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE "client_initial_access_tokens"
         SET "uses" = "uses" + 1
       WHERE "id" = ${id}
         AND "uses" < "max_uses"
         AND "expires_at" > NOW()`;
    return updated === 1;
  }
}
