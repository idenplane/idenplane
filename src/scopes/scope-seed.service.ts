import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { DEFAULT_MAPPER_TARGETS } from './protocol-mapper.executor.js';
import { ORGANIZATION_SCOPE_DEFINITION } from './organization-scope.js';
import {
  GROUP_MEMBERSHIP_MAPPER_TYPE,
  GROUPS_CLAIM,
  GROUPS_SCOPE,
} from './group-membership-claim.js';

// Exported so non-Nest contexts (prisma/seed.ts, migration scripts) can seed
// the same canonical OIDC scope catalog without rewriting it.
export const DEFAULT_SCOPES = [
  {
    name: 'openid',
    description: 'OpenID Connect scope',
    mappers: [
      {
        name: 'sub',
        mapperType: 'oidc-usermodel-attribute-mapper',
        config: { 'user.attribute': 'id', 'claim.name': 'sub' },
      },
    ],
  },
  {
    name: 'profile',
    description: 'User profile information',
    mappers: [
      {
        name: 'username',
        mapperType: 'oidc-usermodel-attribute-mapper',
        config: {
          'user.attribute': 'username',
          'claim.name': 'preferred_username',
        },
      },
      {
        name: 'full name',
        mapperType: 'oidc-full-name-mapper',
        config: {},
      },
      {
        name: 'given name',
        mapperType: 'oidc-usermodel-attribute-mapper',
        config: { 'user.attribute': 'firstName', 'claim.name': 'given_name' },
      },
      {
        name: 'family name',
        mapperType: 'oidc-usermodel-attribute-mapper',
        config: { 'user.attribute': 'lastName', 'claim.name': 'family_name' },
      },
    ],
  },
  {
    name: 'email',
    description: 'Email address',
    mappers: [
      {
        name: 'email',
        mapperType: 'oidc-usermodel-attribute-mapper',
        config: { 'user.attribute': 'email', 'claim.name': 'email' },
      },
      {
        name: 'email verified',
        mapperType: 'oidc-usermodel-attribute-mapper',
        config: {
          'user.attribute': 'emailVerified',
          'claim.name': 'email_verified',
        },
      },
    ],
  },
  {
    name: 'roles',
    description: 'User roles',
    mappers: [
      {
        name: 'realm roles',
        mapperType: 'oidc-role-list-mapper',
        // As Keycloak's: the roles go to the access token only.
        config: {
          'claim.name': 'realm_access',
          'id.token.claim': 'false',
          'userinfo.token.claim': 'false',
        },
      },
    ],
  },
];

export const OPTIONAL_SCOPES = [
  {
    name: 'web-origins',
    description: 'Web origins for CORS',
    mappers: [],
  },
  {
    name: 'offline_access',
    description: 'Offline access for long-lived tokens',
    mappers: [],
  },
  {
    name: GROUPS_SCOPE,
    description: 'Group membership',
    mappers: [
      {
        name: 'group membership',
        mapperType: GROUP_MEMBERSHIP_MAPPER_TYPE,
        config: { 'claim.name': GROUPS_CLAIM, 'full.path': 'false' },
      },
    ],
  },
];

/**
 * Built-in scopes a realm has but no client gets when it is created: an
 * admin assigns them to the clients that should have them. The
 * `organization` scope is one, so the `organization` claim is opt-in per
 * client.
 */
export const CATALOG_ONLY_SCOPES = [ORGANIZATION_SCOPE_DEFINITION];

/**
 * Create the built-in scopes a realm is missing, through `db`: the Prisma
 * client or an open transaction (a realm import seeds inside its own).
 */
export async function seedDefaultScopesIn(
  db: Prisma.TransactionClient,
  realmId: string,
): Promise<void> {
  for (const scopeDef of [
    ...DEFAULT_SCOPES,
    ...OPTIONAL_SCOPES,
    ...CATALOG_ONLY_SCOPES,
  ]) {
    const existing = await db.clientScope.findUnique({
      where: { realmId_name: { realmId, name: scopeDef.name } },
    });
    if (existing) continue;

    await db.clientScope.create({
      data: {
        realmId,
        name: scopeDef.name,
        description: scopeDef.description,
        builtIn: true,
        protocolMappers: {
          create: scopeDef.mappers.map((m) => ({
            name: m.name,
            mapperType: m.mapperType,
            // Where the claims go (access token, ID token, UserInfo), on
            // unless the mapper says otherwise.
            config: { ...DEFAULT_MAPPER_TARGETS, ...m.config },
          })),
        },
      },
    });
  }
}

@Injectable()
export class ScopeSeedService {
  private readonly logger = new Logger(ScopeSeedService.name);

  constructor(private readonly prisma: PrismaService) {}

  async seedDefaultScopes(realmId: string): Promise<void> {
    await seedDefaultScopesIn(this.prisma, realmId);
    this.logger.log(`Seeded default scopes for realm ${realmId}`);
  }

  getDefaultScopeNames(): string[] {
    return DEFAULT_SCOPES.map((s) => s.name);
  }

  getOptionalScopeNames(): string[] {
    return OPTIONAL_SCOPES.map((s) => s.name);
  }
}
